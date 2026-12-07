use super::{Expiry, Revocation, Stop};
use ai_win_driver_kit::{DriverFailure, DriverRefusalCode as Code, DriverTarget};
use std::{
    cell::RefCell,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Foundation::{HINSTANCE, HMODULE, HWND, LPARAM, LRESULT, WPARAM},
        System::{LibraryLoader::GetModuleHandleW, SystemInformation::GetTickCount},
        UI::{
            Accessibility::{HWINEVENTHOOK, SetWinEventHook, UnhookWinEvent},
            Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO, VK_ESCAPE},
            WindowsAndMessaging::{
                CallNextHookEx, DispatchMessageW, EVENT_OBJECT_CREATE, EVENT_OBJECT_DESTROY,
                EVENT_OBJECT_FOCUS, EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_REORDER,
                EVENT_OBJECT_STATECHANGE, EVENT_SYSTEM_DESKTOPSWITCH, EVENT_SYSTEM_FOREGROUND,
                GA_ROOT, GetAncestor, GetForegroundWindow, GetPropW, GetWindowThreadProcessId,
                HHOOK, KBDLLHOOKSTRUCT, LLKHF_INJECTED, LLMHF_INJECTED, MSG, MSLLHOOKSTRUCT,
                MWMO_INPUTAVAILABLE, MsgWaitForMultipleObjectsEx, OBJID_WINDOW, PM_REMOVE,
                PeekMessageW, QS_ALLINPUT, SetWindowsHookExW, UnhookWindowsHookEx, WH_KEYBOARD_LL,
                WH_MOUSE_LL, WINEVENT_OUTOFCONTEXT, WM_WTSSESSION_CHANGE, WTS_CONSOLE_DISCONNECT,
                WTS_REMOTE_DISCONNECT, WTS_SESSION_LOCK,
            },
        },
    },
    core::HSTRING,
};

pub(crate) const SYNTHETIC_TAG: usize = 0x4154_4443;

thread_local! {
    static ACTIVE: RefCell<Option<(DriverTarget, Revocation, u32)>> = const { RefCell::new(None) };
}

fn stop(reason: Stop) {
    ACTIVE.with_borrow(|active| {
        if let Some((_, state, _)) = active {
            state.stop(reason);
        }
    });
}

fn own_input() {
    ACTIVE.with_borrow(|active| {
        if let Some((_, state, _)) = active {
            state.saw_own_input();
        }
    });
}

unsafe extern "system" fn keyboard(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if code >= 0 {
        // SAFETY: Windows passes a borrowed KBDLLHOOKSTRUCT for WH_KEYBOARD_LL notifications.
        let event = unsafe { &*(lp.0 as *const KBDLLHOOKSTRUCT) };
        if !event.flags.contains(LLKHF_INJECTED) || event.dwExtraInfo != SYNTHETIC_TAG {
            let reason = if event.vkCode == u32::from(VK_ESCAPE.0) {
                Stop::Escape
            } else {
                Stop::Input
            };
            stop(reason);
        } else {
            own_input();
        }
    }
    // SAFETY: Pass the original callback arguments to the remaining hook chain.
    unsafe { CallNextHookEx(None, code, wp, lp) }
}

unsafe extern "system" fn mouse(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if code >= 0 {
        // SAFETY: Windows passes a borrowed MSLLHOOKSTRUCT for WH_MOUSE_LL notifications.
        let event = unsafe { &*(lp.0 as *const MSLLHOOKSTRUCT) };
        if event.flags & LLMHF_INJECTED == 0 || event.dwExtraInfo != SYNTHETIC_TAG {
            stop(Stop::Input);
        } else {
            own_input();
        }
    }
    // SAFETY: Pass the original callback arguments to the remaining hook chain.
    unsafe { CallNextHookEx(None, code, wp, lp) }
}

unsafe extern "system" fn window_event(
    _: HWINEVENTHOOK,
    event: u32,
    hwnd: HWND,
    object: i32,
    child: i32,
    thread: u32,
    event_time: u32,
) {
    ACTIVE.with_borrow(|active| {
        let Some((target, state, target_thread)) = active else {
            return;
        };
        if event == EVENT_SYSTEM_DESKTOPSWITCH {
            state.input_changed();
            return;
        }
        if event == EVENT_SYSTEM_FOREGROUND {
            state.input_changed();
            state.foreground_changed(hwnd, target.window_id, event_time);
            return;
        }
        if event == EVENT_OBJECT_DESTROY && object == OBJID_WINDOW.0 && child == 0 {
            state.window_destroyed(hwnd);
            if hwnd.0.addr() as i64 == target.window_id {
                state.stop(Stop::Destroyed);
            }
        }
        let selected = HWND(std::ptr::without_provenance_mut(target.window_id as usize));
        // SAFETY: Lookup only the root of the observed metadata event; no provider calls.
        let root = unsafe { GetAncestor(hwnd, GA_ROOT) };
        let same_window = hwnd == selected || root == selected;
        // Also invalidate background writes if another foreground window changes focus.
        // SAFETY: This reads the current HWND only, retaining no foreign element metadata.
        let foreground_focus = event == EVENT_OBJECT_FOCUS
            && !root.is_invalid()
            && root == unsafe { GetForegroundWindow() };
        if (same_window
            || foreground_focus
            || (event == EVENT_OBJECT_DESTROY && thread == *target_thread))
            && (event == EVENT_OBJECT_FOCUS || (object == OBJID_WINDOW.0 && child == 0))
        {
            state.input_changed();
        }
    });
}

struct Hook(HHOOK);

impl Drop for Hook {
    fn drop(&mut self) {
        // SAFETY: This hook belongs to the worker with the associated message queue.
        let _ = unsafe { UnhookWindowsHookEx(self.0) };
    }
}

struct WindowHook(HWINEVENTHOOK);

impl Drop for WindowHook {
    fn drop(&mut self) {
        // SAFETY: This hook belongs to the worker with the associated message queue.
        let _ = unsafe { UnhookWinEvent(self.0) };
    }
}

pub(crate) struct DisturbanceGuard {
    cancellation: Revocation,
    join: Option<JoinHandle<()>>,
    shutdown: Arc<AtomicBool>,
}

impl DisturbanceGuard {
    pub(crate) fn start(
        target: DriverTarget,
        marker: &str,
        cancellation: Revocation,
        expires: Expiry,
    ) -> Result<Self, DriverFailure> {
        let (ready, initialized) = mpsc::sync_channel(0);
        let state = cancellation.clone();
        let shutdown = Arc::new(AtomicBool::new(false));
        let running = Arc::clone(&shutdown);
        let marker = marker.to_owned();
        let join = thread::spawn(move || {
            let hooks = install();
            let Ok((session, _keyboard, _mouse, _windows)) = hooks else {
                let _ = ready.send(false);
                return;
            };
            let window = HWND(std::ptr::without_provenance_mut(target.window_id as usize));
            // SAFETY: Identify the authorized window's thread to recognize destroyed children.
            let thread = unsafe { GetWindowThreadProcessId(window, None) };
            if thread == 0 {
                let _ = ready.send(false);
                return;
            }
            ACTIVE.with_borrow_mut(|active| *active = Some((target, state.clone(), thread)));
            if ready.send(true).is_ok() {
                monitor(
                    &session,
                    &state,
                    expires,
                    &running,
                    target,
                    &HSTRING::from(marker),
                );
            }
        });
        if initialized.recv().ok() != Some(true) {
            let _ = join.join();
            return Err(DriverFailure::new(
                Code::CapabilityUnavailable,
                "Windows input and session guards could not be installed",
            ));
        }
        Ok(Self {
            cancellation,
            join: Some(join),
            shutdown,
        })
    }
}

impl Drop for DisturbanceGuard {
    fn drop(&mut self) {
        self.shutdown.store(true, Ordering::Release);
        self.cancellation.stop(Stop::Cancelled);
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}

fn install() -> windows::core::Result<(
    crate::screen_state::Notifications,
    Hook,
    Hook,
    [WindowHook; 5],
)> {
    let session = crate::screen_state::Notifications::new()?;
    // SAFETY: Hooks are low-level callbacks local to this process. The accessibility callback filters the
    // granted and previous HWNDs without injecting a module into any process.
    unsafe {
        let HMODULE(module) = GetModuleHandleW(None)?;
        let key = Hook(SetWindowsHookExW(
            WH_KEYBOARD_LL,
            Some(keyboard),
            Some(HINSTANCE(module)),
            0,
        )?);
        let pointer = Hook(SetWindowsHookExW(
            WH_MOUSE_LL,
            Some(mouse),
            Some(HINSTANCE(module)),
            0,
        )?);
        let watch = |first, last| {
            let handle = SetWinEventHook(
                first,
                last,
                None,
                Some(window_event),
                0,
                0,
                WINEVENT_OUTOFCONTEXT,
            );
            if handle.is_invalid() {
                Err(windows::core::Error::from_thread())
            } else {
                Ok(WindowHook(handle))
            }
        };
        let windows = [
            watch(EVENT_OBJECT_CREATE, EVENT_OBJECT_REORDER)?,
            watch(EVENT_OBJECT_FOCUS, EVENT_OBJECT_FOCUS)?,
            watch(EVENT_OBJECT_STATECHANGE, EVENT_OBJECT_LOCATIONCHANGE)?,
            watch(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND)?,
            watch(EVENT_SYSTEM_DESKTOPSWITCH, EVENT_SYSTEM_DESKTOPSWITCH)?,
        ];
        Ok((session, key, pointer, windows))
    }
}

fn monitor(
    session: &crate::screen_state::Notifications,
    state: &Revocation,
    expires: Expiry,
    shutdown: &AtomicBool,
    target: DriverTarget,
    marker: &HSTRING,
) {
    let mut next_check = Instant::now();
    while !shutdown.load(Ordering::Acquire) {
        let now = Instant::now();
        if expires.check().is_err() {
            state.stop(Stop::Expired);
        }
        if now >= next_check {
            let selected = HWND(std::ptr::without_provenance_mut(
                target.window_id.cast_unsigned() as usize,
            ));
            // SAFETY: This reads the shell's lifecycle marker from its already selected HWND.
            if unsafe { GetPropW(selected, marker).0.addr() } != 1 {
                state.stop(Stop::Destroyed);
            }
            if !crate::screen_state::interactive_desktop() {
                state.stop(Stop::Secure);
            }
            next_check = now + Duration::from_millis(100);
        }

        // SAFETY: Runs on the owner thread for every hook and notification window. The loop
        // handles notifications before dispatch and wakes periodically on expiry or revocation.
        unsafe {
            let _ = MsgWaitForMultipleObjectsEx(None, 25, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
            let mut message = MSG::default();
            for _ in 0..64 {
                if !PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
                    break;
                }
                if message.hwnd == session.hwnd()
                    && message.message == WM_WTSSESSION_CHANGE
                    && matches!(
                        message.wParam.0 as u32,
                        WTS_SESSION_LOCK | WTS_CONSOLE_DISCONNECT | WTS_REMOTE_DISCONNECT
                    )
                {
                    state.stop(Stop::Secure);
                }
                DispatchMessageW(&message);
            }
        }
    }
}

pub(crate) fn require_quiet(state: &Revocation) -> Result<(), DriverFailure> {
    state.check()?;
    if state.has_own_input() {
        // The last-input clock includes SendInput. The installed hooks independently revoke
        // the grant on every input packet other than this driver's tagged events.
        return Ok(());
    }
    let mut input = LASTINPUTINFO {
        cbSize: size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    // SAFETY: The structure is initialized with its header size and stays local.
    if unsafe {
        GetLastInputInfo(&mut input).as_bool() && GetTickCount().wrapping_sub(input.dwTime) >= 300
    } {
        return Ok(());
    }
    Err(DriverFailure::new(
        Code::UserTyping,
        "The input device was used within the last 300 ms",
    ))
}
