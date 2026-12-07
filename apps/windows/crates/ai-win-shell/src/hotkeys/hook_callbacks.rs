use super::{super::keyboard_handoff::ATD_INPUT_TAG, INPUT};
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    UI::{Accessibility::HWINEVENTHOOK, WindowsAndMessaging::*},
};

pub(super) unsafe extern "system" fn context_changed(
    _: HWINEVENTHOOK,
    _: u32,
    _: HWND,
    _: i32,
    _: i32,
    _: u32,
    _: u32,
) {
    INPUT.with_borrow_mut(|state| {
        if let Some(input) = state {
            input.reset();
        }
    });
}

pub(super) unsafe extern "system" fn keyboard(code: i32, msg: WPARAM, data: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32
        && matches!(
            msg.0 as u32,
            WM_KEYDOWN | WM_KEYUP | WM_SYSKEYDOWN | WM_SYSKEYUP
        )
    {
        // SAFETY: HC_ACTION guarantees the lifetime of this KBDLLHOOKSTRUCT for the callback.
        let event = unsafe { &*(data.0 as *const KBDLLHOOKSTRUCT) };
        if event.flags.0 & (LLKHF_INJECTED | LLKHF_LOWER_IL_INJECTED).0 == 0
            && event.dwExtraInfo != ATD_INPUT_TAG
            && let Ok(vk) = u8::try_from(event.vkCode)
        {
            INPUT.with_borrow_mut(|state| {
                if let Some(input) = state {
                    input.hardware_key(
                        vk,
                        matches!(msg.0 as u32, WM_KEYDOWN | WM_SYSKEYDOWN),
                        event.time,
                    );
                }
            });
        }
    }
    // SAFETY: Pass the original event to the hook chain without modification.
    unsafe { CallNextHookEx(None, code, msg, data) }
}

pub(super) unsafe extern "system" fn mouse(code: i32, msg: WPARAM, data: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        let cancels_tap = matches!(
            msg.0 as u32,
            WM_LBUTTONDOWN
                | WM_RBUTTONDOWN
                | WM_MBUTTONDOWN
                | WM_XBUTTONDOWN
                | WM_MOUSEWHEEL
                | WM_MOUSEHWHEEL
        );
        INPUT.with_borrow_mut(|state| {
            let Some(input) = state.as_mut() else { return };
            if !input.watches_physical_input() && !(cancels_tap && input.active) {
                return;
            }
            // SAFETY: HC_ACTION guarantees this MSLLHOOKSTRUCT for the callback's lifetime.
            let event = unsafe { &*(data.0 as *const MSLLHOOKSTRUCT) };
            if event.flags & (LLMHF_INJECTED | LLMHF_LOWER_IL_INJECTED) == 0
                && event.dwExtraInfo != ATD_INPUT_TAG
            {
                input.physical_input();
                if cancels_tap && input.active {
                    input.cancel_press();
                }
            }
        });
    }
    // SAFETY: Pass the original event to the hook chain without modification.
    unsafe { CallNextHookEx(None, code, msg, data) }
}
