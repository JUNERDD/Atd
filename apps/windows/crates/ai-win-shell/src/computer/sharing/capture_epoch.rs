use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use windows::{
    Win32::{
        Foundation::{E_FAIL, HWND},
        System::{Com::*, Variant::VARIANT},
        UI::{Accessibility::*, WindowsAndMessaging::*},
    },
    core::{Ref, Result, implement},
};

// All observers track changes only. No sender, HWND, control names or values are retained.
static GENERATION: AtomicU64 = AtomicU64::new(1);

#[implement(
    IUIAutomationFocusChangedEventHandler,
    IUIAutomationPropertyChangedEventHandler
)]
struct Changes;

impl IUIAutomationFocusChangedEventHandler_Impl for Changes_Impl {
    fn HandleFocusChangedEvent(&self, _: Ref<IUIAutomationElement>) -> Result<()> {
        GENERATION.fetch_add(1, Ordering::AcqRel);
        Ok(())
    }
}

impl IUIAutomationPropertyChangedEventHandler_Impl for Changes_Impl {
    fn HandlePropertyChangedEvent(
        &self,
        _: Ref<IUIAutomationElement>,
        _: UIA_PROPERTY_ID,
        _: &VARIANT,
    ) -> Result<()> {
        GENERATION.fetch_add(1, Ordering::AcqRel);
        Ok(())
    }
}

unsafe extern "system" fn changed(
    _: HWINEVENTHOOK,
    _: u32,
    _: HWND,
    _: i32,
    _: i32,
    _: u32,
    _: u32,
) {
    GENERATION.fetch_add(1, Ordering::AcqRel);
}

pub(super) struct Watch {
    stop: Arc<AtomicBool>,
    generation: u64,
    since: i64,
}

impl Watch {
    pub fn new() -> Option<Self> {
        let stop = Arc::new(AtomicBool::new(false));
        let exit = stop.clone();
        let (ready, answer) = mpsc::sync_channel(1);
        thread::Builder::new()
            .name("capture-privacy-events".into())
            .spawn(move || {
                // SAFETY: This worker creates, subscribes and releases UIA in its own MTA.
                if unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_err() {
                    return;
                }
                let _ = watch_events(&exit, ready);
                exit.store(true, Ordering::Release);
                // SAFETY: This worker successfully initialized COM above.
                unsafe { CoUninitialize() };
            })
            .ok()?;
        let watcher = Self {
            stop,
            generation: 0,
            since: i64::MAX,
        };
        answer.recv_timeout(Duration::from_secs(2)).ok()?;
        Some(watcher)
    }

    pub fn start_sample(&mut self) -> Option<(u64, i64)> {
        let generation = GENERATION.load(Ordering::Acquire);
        if self.generation != generation {
            self.since = qpc_time()?;
            self.generation = generation;
        }
        self.current(generation).then_some((generation, self.since))
    }

    pub fn guard(&self) -> Arc<dyn Fn() -> bool + Send + Sync> {
        let stop = self.stop.clone();
        let generation = self.generation;
        Arc::new(move || {
            !stop.load(Ordering::Acquire) && GENERATION.load(Ordering::Acquire) == generation
        })
    }

    pub fn unchanged(&self) -> bool {
        self.current(self.generation)
    }

    pub fn current(&self, generation: u64) -> bool {
        !self.stop.load(Ordering::Acquire) && GENERATION.load(Ordering::Acquire) == generation
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
    }
}

fn watch_events(stop: &AtomicBool, ready: mpsc::SyncSender<()>) -> Result<()> {
    // SAFETY: Only metadata events are subscribed. All handles and interfaces are retained until unsubscription.
    unsafe {
        let uia: IUIAutomation = CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)?;
        let root = uia.GetRootElement()?;
        let focus: IUIAutomationFocusChangedEventHandler = Changes.into();
        let property: IUIAutomationPropertyChangedEventHandler = Changes.into();
        uia.AddFocusChangedEventHandler(None, &focus)?;
        let subscription = uia.AddPropertyChangedEventHandlerNativeArray(
            &root,
            TreeScope_Subtree,
            None,
            &property,
            &[UIA_IsPasswordPropertyId],
        );
        if let Err(error) = subscription {
            let _ = uia.RemoveFocusChangedEventHandler(&focus);
            return Err(error);
        }
        let hooks = [
            EVENT_SYSTEM_FOREGROUND,
            EVENT_SYSTEM_DESKTOPSWITCH,
            EVENT_OBJECT_FOCUS,
        ]
        .map(|event| {
            SetWinEventHook(
                event,
                event,
                None,
                Some(changed),
                0,
                0,
                WINEVENT_OUTOFCONTEXT,
            )
        });
        if hooks.iter().all(|hook| !hook.is_invalid()) && ready.send(()).is_ok() {
            let mut msg = MSG::default();
            while !stop.load(Ordering::Acquire) {
                while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                    DispatchMessageW(&msg);
                }
                thread::sleep(Duration::from_millis(5));
            }
        }
        for hook in hooks.into_iter().filter(|hook| !hook.is_invalid()) {
            let _ = UnhookWinEvent(hook);
        }
        let _ = uia.RemovePropertyChangedEventHandler(&root, &property);
        let _ = uia.RemoveFocusChangedEventHandler(&focus);
    }
    Ok(())
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn QueryPerformanceCounter(counter: *mut i64) -> i32;
    fn QueryPerformanceFrequency(frequency: *mut i64) -> i32;
}

// WGC SystemRelativeTime is QPC expressed in 100 ns units.
fn qpc_time() -> Option<i64> {
    let (mut ticks, mut hz) = (0i64, 0i64);
    // SAFETY: Kernel32 writes the performance clock and its positive, fixed frequency to these locals.
    if unsafe {
        QueryPerformanceCounter(&mut ticks) == 0 || QueryPerformanceFrequency(&mut hz) == 0
    } || hz <= 0
    {
        return None;
    }
    i64::try_from(i128::from(ticks) * 10_000_000 / i128::from(hz)).ok()
}

pub fn captured_at(frame: i64, since: i64) -> Result<Option<String>> {
    let now = qpc_time().ok_or(E_FAIL)?;
    if frame <= since || frame > now || frame <= 0 {
        return Ok(None);
    }
    let age = time::Duration::nanoseconds((now - frame).checked_mul(100).ok_or(E_FAIL)?);
    let utc = OffsetDateTime::now_utc().checked_sub(age).ok_or(E_FAIL)?;
    Ok(Some(utc.format(&Rfc3339).map_err(|_| E_FAIL)?))
}
