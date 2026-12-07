use crate::capabilities::surfaces::selection::{
    Failure,
    target::{Identity, Target, desktop_ready, foreground},
    write_target::{EditSnapshot, PressField, edit_behind_panel, focused_edit},
};
use std::{
    cell::RefCell,
    sync::{Arc, Weak},
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::HWND,
    UI::{
        Accessibility::{HWINEVENTHOOK, SetWinEventHook, UnhookWinEvent},
        WindowsAndMessaging::{
            EVENT_OBJECT_DESTROY, EVENT_OBJECT_FOCUS, EVENT_OBJECT_TEXTSELECTIONCHANGED,
            EVENT_OBJECT_VALUECHANGE, EVENT_SYSTEM_FOREGROUND, GA_ROOT, GetAncestor, OBJID_WINDOW,
            WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS,
        },
    },
};

const MAX_RECENT_AGE: Duration = Duration::from_secs(15);
const SAMPLE_INTERVAL: Duration = Duration::from_millis(125);

#[derive(Clone)]
pub(super) struct Candidate {
    pub identity: Identity,
    snapshot: EditSnapshot,
    pub app: String,
}

impl Candidate {
    pub(super) fn replaces(&self) -> bool {
        self.snapshot.replaces()
    }
}

pub(super) struct FocusedPress {
    pub target: Candidate,
    pub field: Arc<PressField>,
}

#[derive(Default)]
struct Monitor {
    hooks: Option<Hooks>,
    tried: bool,
    sample: Option<(Candidate, Instant)>,
    sampled_at: Option<Instant>,
    pending: Option<(usize, Weak<PressField>)>,
}

struct Hooks(Vec<HWINEVENTHOOK>);

thread_local! {
    static MONITOR: RefCell<Monitor> = RefCell::new(Monitor::default());
}

impl Drop for Hooks {
    fn drop(&mut self) {
        for hook in self.0.drain(..) {
            // SAFETY: The installing STA owns and unregisters these out-of-context subscriptions.
            let _ = unsafe { UnhookWinEvent(hook) };
        }
    }
}

fn ensure_monitor() -> bool {
    if MONITOR.with_borrow_mut(|monitor| std::mem::replace(&mut monitor.tried, true)) {
        return MONITOR.with_borrow(|monitor| monitor.hooks.is_some());
    }
    let mut hooks = Hooks(Vec::new());
    for event in [
        EVENT_SYSTEM_FOREGROUND,
        EVENT_OBJECT_FOCUS,
        EVENT_OBJECT_DESTROY,
        EVENT_OBJECT_TEXTSELECTIONCHANGED,
        EVENT_OBJECT_VALUECHANGE,
    ] {
        // SAFETY: This out-of-context callback only invalidates the saved foreground field
        // metadata on the installing STA. It does not inject code in any target process.
        let hook = unsafe {
            SetWinEventHook(
                event,
                event,
                None,
                Some(window_changed),
                0,
                0,
                WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
            )
        };
        if hook.is_invalid() {
            return false;
        }
        hooks.0.push(hook);
    }
    MONITOR.with_borrow_mut(|monitor| monitor.hooks = Some(hooks));
    true
}

unsafe extern "system" fn window_changed(
    _hook: HWINEVENTHOOK,
    event: u32,
    hwnd: HWND,
    object: i32,
    child: i32,
    _thread: u32,
    _time: u32,
) {
    if hwnd.is_invalid() {
        return;
    }
    let handle = hwnd.0 as usize;
    let root = if event == EVENT_OBJECT_FOCUS {
        // SAFETY: Query only the root of the HWND delivered by the event.
        unsafe { GetAncestor(hwnd, GA_ROOT) }.0 as usize
    } else {
        0
    };
    let changed = |saved_root: usize, saved_child: usize| match event {
        EVENT_SYSTEM_FOREGROUND => handle != saved_root,
        EVENT_OBJECT_FOCUS => root == saved_root && handle != saved_root && handle != saved_child,
        EVENT_OBJECT_DESTROY => {
            object == OBJID_WINDOW.0
                && child == 0
                && (handle == saved_child || handle == saved_root)
        }
        _ => false,
    };
    MONITOR.with_borrow_mut(|monitor| {
        if let Some((saved_root, saved)) = &monitor.pending
            && let Some(press) = saved.upgrade()
        {
            if changed(*saved_root, press.handle()) {
                press.changed();
            } else if handle == press.handle()
                && matches!(
                    event,
                    EVENT_OBJECT_TEXTSELECTIONCHANGED | EVENT_OBJECT_VALUECHANGE
                )
            {
                press.selection_changed();
            }
        }
        if let Some((candidate, _)) = &monitor.sample
            && changed(
                candidate.identity.window_handle(),
                candidate.snapshot.handle(),
            )
        {
            monitor.sample = None;
            monitor.sampled_at = None;
        }
    });
}

pub(super) fn press(owner: HWND) -> Result<FocusedPress, Failure> {
    let mut target = current(owner, true).ok_or(Failure::TargetChanged)?;
    if foreground() == owner.0 as usize {
        target.snapshot = edit_behind_panel(target.identity, owner)?;
    }
    let field = Arc::new(PressField::new(target.snapshot));
    MONITOR.with_borrow_mut(|monitor| {
        if let Some((_, previous)) = monitor.pending.take()
            && let Some(previous) = previous.upgrade()
        {
            previous.changed();
        }
        monitor.pending = Some((target.identity.window_handle(), Arc::downgrade(&field)));
    });
    Ok(FocusedPress { target, field })
}

pub(super) fn current(owner: HWND, at_press: bool) -> Option<Candidate> {
    if !desktop_ready() {
        MONITOR.with_borrow_mut(|monitor| {
            monitor.sample = None;
            if let Some((_, press)) = monitor.pending.take()
                && let Some(press) = press.upgrade()
            {
                press.changed();
            }
        });
        return None;
    }
    if !ensure_monitor() {
        return None;
    }
    let hwnd = foreground();
    if hwnd == owner.0 as usize {
        return MONITOR.with_borrow(|monitor| {
            let (candidate, seen) = monitor.sample.as_ref()?;
            (seen.elapsed() <= MAX_RECENT_AGE).then(|| candidate.clone())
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
    let app = target.identity.app_name()?;
    let snapshot = focused_edit(target).ok()?;
    Some(Candidate {
        identity: target.identity,
        snapshot,
        app,
    })
}
