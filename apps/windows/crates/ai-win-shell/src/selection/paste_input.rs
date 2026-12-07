use super::{clipboard_paste::Dispatch, worker::Gate};
use crate::capabilities::surfaces::hotkeys::keyboard_handoff::ATD_INPUT_TAG;
use std::{
    mem::size_of,
    thread,
    time::{Duration, Instant},
};
use windows::Win32::UI::Input::KeyboardAndMouse::*;

const RELEASE_WAIT: Duration = Duration::from_millis(400);

pub(super) fn stable_release(active: &Gate) -> bool {
    release(|| active(), VK_V)
}

pub(super) fn release(active: impl Fn() -> bool, key: VIRTUAL_KEY) -> bool {
    let until = Instant::now() + RELEASE_WAIT;
    let mut idle = None;
    while Instant::now() < until && active() {
        let held = [
            VK_LCONTROL,
            VK_RCONTROL,
            VK_LSHIFT,
            VK_RSHIFT,
            VK_LMENU,
            VK_RMENU,
            VK_LWIN,
            VK_RWIN,
            key,
        ]
        .into_iter()
        .any(|key| {
            // SAFETY: Querying these fixed keys does not consume or generate input.
            unsafe { GetAsyncKeyState(i32::from(key.0)) < 0 }
        });
        if held {
            idle = None;
        } else if idle.get_or_insert_with(Instant::now).elapsed() >= Duration::from_millis(32) {
            return true;
        }
        thread::sleep(Duration::from_millis(16));
    }
    false
}

pub(super) fn send_paste() -> Dispatch {
    dispatch_control(VK_V)
}

pub(super) fn send_control(key: VIRTUAL_KEY) -> bool {
    dispatch_control(key) == Dispatch::Queued
}

fn dispatch_control(key: VIRTUAL_KEY) -> Dispatch {
    fn event(key: VIRTUAL_KEY, flags: KEYBD_EVENT_FLAGS) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: key,
                    dwFlags: flags,
                    dwExtraInfo: ATD_INPUT_TAG,
                    ..Default::default()
                },
            },
        }
    }
    let input = [
        event(VK_CONTROL, KEYBD_EVENT_FLAGS(0)),
        event(key, KEYBD_EVENT_FLAGS(0)),
        event(key, KEYEVENTF_KEYUP),
        event(VK_CONTROL, KEYEVENTF_KEYUP),
    ];
    // SAFETY: All four tagged events are initialized. This call only follows native consent,
    // exact foreground checks and 32ms stability without pressed modifiers.
    let inserted = unsafe { SendInput(&input, size_of::<INPUT>() as i32) };
    if inserted == 4 {
        return Dispatch::Queued;
    }
    let releases: &[INPUT] = match inserted {
        1 | 3 => &input[3..],
        2 => &input[2..],
        _ => &[],
    };
    if !releases.is_empty() {
        // SAFETY: Balance only key-down events Windows reported queuing for this synthetic paste.
        let _ = unsafe { SendInput(releases, size_of::<INPUT>() as i32) };
    }
    if inserted >= 2 {
        Dispatch::Partial
    } else {
        Dispatch::NoPaste
    }
}
