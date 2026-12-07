use super::target::foreground;
use crate::capabilities::surfaces::hotkeys::keyboard_handoff::ATD_INPUT_TAG;
use std::{
    cell::{Cell, RefCell},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU8, AtomicU64, Ordering},
        mpsc::sync_channel,
    },
    thread,
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::{HINSTANCE, LPARAM, LRESULT, POINT, WPARAM},
    System::{LibraryLoader::GetModuleHandleW, Threading::GetCurrentThreadId},
    UI::{Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
};

pub(super) const ALT: u8 = 1;
pub(super) const CONTROL: u8 = 2;
pub(super) const SHIFT: u8 = 4;
const OTHER: u8 = 8;
const MIN_DRAG: u32 = 6;

#[derive(Clone, Copy, Debug)]
pub(super) struct Gesture {
    pub hwnd: usize,
    pub from: (i32, i32),
    pub to: (i32, i32),
    pub since: Option<u64>,
    epoch: u64,
}

struct Press {
    hwnd: usize,
    position: POINT,
    epoch: u64,
    when: Instant,
    since: Option<u64>,
}

struct HookState {
    state: Arc<State>,
    down: Cell<Option<Press>>,
}

thread_local! { static HOOK: RefCell<Option<HookState>> = const { RefCell::new(None) }; }

#[derive(Default)]
struct State {
    ready: AtomicBool,
    modifiers: AtomicU8,
    epoch: AtomicU64,
    last: Mutex<Option<Gesture>>,
}

pub(super) struct Monitor {
    state: Arc<State>,
    thread: u32,
}

impl Monitor {
    pub(super) fn open(wake: Arc<dyn Fn() + Send + Sync>) -> Option<Self> {
        let state = Arc::new(State::default());
        let running = state.clone();
        let (ready, receive) = sync_channel(1);
        thread::Builder::new()
            .name("windows-selection-gestures".into())
            .spawn(move || {
                let mut message = MSG::default();
                // SAFETY: These hook calls and messages belong to this dedicated Win32 message thread.
                let started = unsafe {
                    let _ = PeekMessageW(&mut message, None, 0, 0, PM_NOREMOVE);
                    let Ok(module) = GetModuleHandleW(None) else {
                        return;
                    };
                    SetWindowsHookExW(WH_MOUSE_LL, Some(mouse), Some(HINSTANCE(module.0)), 0)
                };
                let Ok(hook) = started else {
                    return;
                };
                HOOK.with(|slot| {
                    slot.replace(Some(HookState {
                        state: running.clone(),
                        down: Cell::new(None),
                    }))
                });
                WAKE.with(|slot| slot.replace(Some(wake)));
                running.ready.store(true, Ordering::Release);
                // SAFETY: GetCurrentThreadId identifies only this hook thread. GetMessage blocks
                // until this thread's next low-level notification or shutdown WM_QUIT.
                unsafe {
                    let thread = GetCurrentThreadId();
                    if ready.send(thread).is_ok() {
                        while GetMessageW(&mut message, None, 0, 0).0 > 0 {
                            DispatchMessageW(&message);
                        }
                    }
                    let _ = UnhookWindowsHookEx(hook);
                }
                running.ready.store(false, Ordering::Release);
                running.epoch.fetch_add(1, Ordering::AcqRel);
            })
            .ok()?;
        Some(Self {
            state,
            thread: receive.recv_timeout(Duration::from_millis(500)).ok()?,
        })
    }

    pub(super) fn ready(&self) -> bool {
        self.state.ready.load(Ordering::Acquire)
    }

    pub(super) fn set(&self, modifiers: u8) {
        if self.state.modifiers.swap(modifiers, Ordering::AcqRel) != modifiers {
            self.state.epoch.fetch_add(1, Ordering::AcqRel);
        }
    }

    pub(super) fn take(&self) -> Option<Gesture> {
        self.state.last.try_lock().ok()?.take().filter(|gesture| {
            self.state.modifiers.load(Ordering::Acquire) != 0
                && self.state.epoch.load(Ordering::Acquire) == gesture.epoch
                && foreground() == gesture.hwnd
        })
    }

    pub(super) fn watch(&self, gesture: Gesture) -> impl Fn() -> bool + Send + Sync + 'static {
        let state = self.state.clone();
        move || {
            state.ready.load(Ordering::Acquire)
                && state.modifiers.load(Ordering::Acquire) != 0
                && state.epoch.load(Ordering::Acquire) == gesture.epoch
                && foreground() == gesture.hwnd
        }
    }
}

impl Drop for Monitor {
    fn drop(&mut self) {
        self.set(0);
        // SAFETY: Only the message thread created for this hook receives WM_QUIT.
        let _ = unsafe { PostThreadMessageW(self.thread, WM_QUIT, WPARAM(0), LPARAM(0)) };
    }
}

thread_local! { static WAKE: RefCell<Option<Arc<dyn Fn() + Send + Sync>>> = const { RefCell::new(None) }; }

unsafe extern "system" fn mouse(code: i32, message: WPARAM, parameter: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32
        && matches!(
            message.0 as u32,
            WM_LBUTTONDOWN | WM_LBUTTONUP | WM_RBUTTONDOWN | WM_MOUSEWHEEL
        )
    {
        // SAFETY: For HC_ACTION on WH_MOUSE_LL Win32 supplies one MSLLHOOKSTRUCT for this call.
        if let Some(input) = unsafe { (parameter.0 as *const MSLLHOOKSTRUCT).as_ref() }
            && input.flags & (LLMHF_INJECTED | LLMHF_LOWER_IL_INJECTED) == 0
            && input.dwExtraInfo != ATD_INPUT_TAG
        {
            HOOK.with_borrow(|slot| {
                if let Some(observer) = slot.as_ref() {
                    observer.observe(message.0 as u32, input.pt);
                }
            });
        }
    }
    // SAFETY: Forward unmodified callback arguments to the next hook. Never consume app input.
    unsafe { CallNextHookEx(None, code, message, parameter) }
}

impl HookState {
    fn observe(&self, message: u32, point: POINT) {
        let required = self.state.modifiers.load(Ordering::Acquire);
        if required == 0 {
            return;
        }
        let epoch = self
            .state
            .epoch
            .fetch_add(1, Ordering::AcqRel)
            .wrapping_add(1);
        if required != held_modifiers() {
            self.down.take();
            return;
        }
        let window = foreground();
        if message == WM_LBUTTONDOWN {
            self.down.set(Some(Press {
                hwnd: window,
                position: point,
                epoch,
                when: Instant::now(),
                since: super::wps_adapter::unix_millis(),
            }));
        } else if let Some(before) = self.down.take()
            && message == WM_LBUTTONUP
            && before.epoch.wrapping_add(1) == epoch
            && before.hwnd == window
            && window != 0
            && before.when.elapsed() <= Duration::from_secs(8)
            && (before.position.x.abs_diff(point.x) >= MIN_DRAG
                || before.position.y.abs_diff(point.y) >= MIN_DRAG)
            && let Ok(mut slot) = self.state.last.try_lock()
        {
            slot.replace(Gesture {
                hwnd: window,
                from: (before.position.x, before.position.y),
                to: (point.x, point.y),
                since: before.since,
                epoch,
            });
            WAKE.with_borrow(|wake| {
                if let Some(wake) = wake {
                    wake();
                }
            });
        }
    }
}

fn held_modifiers() -> u8 {
    [
        (VK_MENU, ALT),
        (VK_CONTROL, CONTROL),
        (VK_SHIFT, SHIFT),
        (VK_LWIN, OTHER),
        (VK_RWIN, OTHER),
    ]
    .into_iter()
    .fold(0, |set, (key, mask)| {
        // SAFETY: Only four registered modifier families are sampled for this explicit gesture.
        if unsafe { GetAsyncKeyState(i32::from(key.0)) } < 0 {
            set | mask
        } else {
            set
        }
    })
}
