use super::{Revocation, Stop};
use ai_win_driver_kit::{DriverFailure, DriverRefusalCode as Code, DriverTarget};
use std::{
    cell::RefCell,
    sync::mpsc,
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::{HINSTANCE, HMODULE, HWND, LPARAM, LRESULT, WPARAM},
    System::{LibraryLoader::GetModuleHandleW, SystemInformation::GetTickCount},
    UI::{
        Accessibility::{HWINEVENTHOOK, SetWinEventHook, UnhookWinEvent},
        Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO, VK_ESCAPE},
        WindowsAndMessaging::{
            CallNextHookEx, DispatchMessageW, EVENT_OBJECT_DESTROY, HHOOK, KBDLLHOOKSTRUCT,
            LLKHF_INJECTED, LLMHF_INJECTED, MSG, MSLLHOOKSTRUCT, MWMO_INPUTAVAILABLE,
            MsgWaitForMultipleObjectsEx, OBJID_WINDOW, PM_REMOVE, PeekMessageW, QS_ALLINPUT,
            SetWindowsHookExW, UnhookWindowsHookEx, WH_KEYBOARD_LL, WH_MOUSE_LL,
            WINEVENT_OUTOFCONTEXT, WM_WTSSESSION_CHANGE, WTS_CONSOLE_DISCONNECT,
            WTS_REMOTE_DISCONNECT, WTS_SESSION_LOCK,
        },
    },
};

pub(crate) const SYNTHETIC_TAG: usize = 0x4154_4443;

thread_local! {
    static ACTIVE: RefCell<Option<(DriverTarget, Revocation)>> = const { RefCell::new(None) };
}

fn stop(reason: Stop) {
    ACTIVE.with_borrow(|active| {
        if let Some((_, state)) = active {
            state.stop(reason);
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
        }
    }
    // SAFETY: Pass the original callback arguments to the remaining hook chain.
    unsafe { CallNextHookEx(None, code, wp, lp) }
}

unsafe extern "system" fn window_destroyed(
    _: HWINEVENTHOOK,
    _: u32,
    hwnd: HWND,
    object: i32,
    child: i32,
    _: u32,
    _: u32,
) {
    if object == OBJID_WINDOW.0 && child == 0 {
        ACTIVE.with_borrow(|active| {
            if let Some((target, state)) = active
                && hwnd.0.addr() as i64 == target.window_id
            {
                state.stop(Stop::Destroyed);
            }
        });
    }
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
}

impl DisturbanceGuard {
    pub(crate) fn start(
        target: DriverTarget,
        cancellation: Revocation,
        expires: Instant,
    ) -> Result<Self, DriverFailure> {
        let (ready, initialized) = mpsc::sync_channel(0);
        let state = cancellation.clone();
        let join = thread::spawn(move || {
            let hooks = install(target);
            let Ok((session, _keyboard, _mouse, _window)) = hooks else {
                let _ = ready.send(false);
                return;
            };
            ACTIVE.with_borrow_mut(|active| *active = Some((target, state.clone())));
            if ready.send(true).is_ok() {
                monitor(&session, &state, expires);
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
        })
    }
}

impl Drop for DisturbanceGuard {
    fn drop(&mut self) {
        self.cancellation.stop(Stop::Cancelled);
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}

fn install(
    target: DriverTarget,
) -> windows::core::Result<(crate::screen_state::Notifications, Hook, Hook, WindowHook)> {
    let session = crate::screen_state::Notifications::new()?;
    // SAFETY: Hooks are low-level callbacks local to this process. The target PID filters the
    // out-of-context accessibility event; no module is injected into it.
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
        let window = SetWinEventHook(
            EVENT_OBJECT_DESTROY,
            EVENT_OBJECT_DESTROY,
            None,
            Some(window_destroyed),
            target.pid,
            0,
            WINEVENT_OUTOFCONTEXT,
        );
        if window.is_invalid() {
            return Err(windows::core::Error::from_thread());
        }
        Ok((session, key, pointer, WindowHook(window)))
    }
}

fn monitor(session: &crate::screen_state::Notifications, state: &Revocation, expires: Instant) {
    let mut next_check = Instant::now();
    while state.check().is_ok() {
        let now = Instant::now();
        if now >= expires {
            state.stop(Stop::Cancelled);
            break;
        }
        if now >= next_check {
            if crate::screen_state::check().is_err() {
                state.stop(Stop::Secure);
                break;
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

pub(crate) fn require_quiet() -> Result<(), DriverFailure> {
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
