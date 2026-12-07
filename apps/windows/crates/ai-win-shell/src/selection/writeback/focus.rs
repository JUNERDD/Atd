use crate::capabilities::surfaces::selection::{
    target::{Identity, Target, desktop_ready, foreground},
    write_target::focused_edit,
};
use std::{
    cell::RefCell,
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::HWND,
    UI::{
        Accessibility::{HWINEVENTHOOK, SetWinEventHook, UnhookWinEvent},
        WindowsAndMessaging::{
            EVENT_SYSTEM_FOREGROUND, WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS,
        },
    },
};

const MAX_RECENT_AGE: Duration = Duration::from_secs(15);
const SAMPLE_INTERVAL: Duration = Duration::from_millis(125);

#[derive(Clone)]
pub(super) struct Candidate {
    pub identity: Identity,
    pub replaces: bool,
    pub app: String,
}

#[derive(Default)]
struct Monitor {
    hook: Option<HWINEVENTHOOK>,
    sample: Option<(Candidate, Instant)>,
    sampled_at: Option<Instant>,
}

thread_local! {
    static MONITOR: RefCell<Monitor> = RefCell::new(Monitor::default());
}

impl Drop for Monitor {
    fn drop(&mut self) {
        if let Some(hook) = self.hook.take() {
            // SAFETY: The installing STA owns and unregisters the out-of-context subscription.
            let _ = unsafe { UnhookWinEvent(hook) };
        }
    }
}

fn ensure_monitor() {
    if MONITOR.with_borrow(|monitor| monitor.hook.is_some()) {
        return;
    }
    // SAFETY: This out-of-context callback is delivered by the current STA. No external process
    // code is injected; the callback only retires stale foreground metadata.
    let hook = unsafe {
        SetWinEventHook(
            EVENT_SYSTEM_FOREGROUND,
            EVENT_SYSTEM_FOREGROUND,
            None,
            Some(foreground_changed),
            0,
            0,
            WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
        )
    };
    if !hook.is_invalid() {
        MONITOR.with_borrow_mut(|monitor| monitor.hook = Some(hook));
    }
}

unsafe extern "system" fn foreground_changed(
    _hook: HWINEVENTHOOK,
    _event: u32,
    hwnd: HWND,
    _object: i32,
    _child: i32,
    _thread: u32,
    _time: u32,
) {
    MONITOR.with_borrow_mut(|monitor| {
        if let Some((candidate, _)) = &monitor.sample
            && candidate.identity.window_handle() != hwnd.0 as usize
        {
            monitor.sample = None;
            monitor.sampled_at = None;
        }
    });
}

pub(super) fn current(owner: HWND, at_press: bool) -> Option<Candidate> {
    if !desktop_ready() {
        MONITOR.with_borrow_mut(|monitor| monitor.sample = None);
        return None;
    }
    ensure_monitor();
    let hwnd = foreground();
    if hwnd == owner.0 as usize {
        return MONITOR.with_borrow(|monitor| {
            let (candidate, seen) = monitor.sample.as_ref()?;
            (monitor.hook.is_some() && seen.elapsed() <= MAX_RECENT_AGE).then(|| candidate.clone())
        });
    }
    let cached = MONITOR.with_borrow(|monitor| monitor.sample.clone());
    let due = MONITOR.with_borrow(|monitor| {
        monitor
            .sampled_at
            .is_none_or(|t| t.elapsed() >= SAMPLE_INTERVAL)
    });
    if !at_press && !due {
        return cached
            .filter(|(target, _)| target.identity.window_handle() == hwnd)
            .map(|(candidate, _)| candidate);
    }

    let fresh = sample(hwnd);
    MONITOR.with_borrow_mut(|monitor| {
        monitor.sampled_at = Some(Instant::now());
        monitor.sample = fresh.clone().map(|candidate| (candidate, Instant::now()));
    });
    fresh
}

fn sample(hwnd: usize) -> Option<Candidate> {
    let target = Target::capture(hwnd).ok()?;
    let replaces = focused_edit(target)?;
    let app = target.identity.app_name()?;
    target.verify(false).ok()?;
    Some(Candidate {
        identity: target.identity,
        replaces,
        app,
    })
}
