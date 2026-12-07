use std::cell::Cell;
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM},
    Graphics::Gdi::ClientToScreen,
    UI::WindowsAndMessaging::*,
};

const SYNTHETIC: isize = 0x4154_4443;

thread_local! {
    static TRIGGER: Cell<Option<u32>> = const { Cell::new(None) };
}

pub(super) fn arm(window: HWND, button: HWND, after_first: bool) {
    TRIGGER.set(Some(if after_first {
        WM_LBUTTONUP
    } else {
        WM_MOUSEMOVE
    }));
    // SAFETY: Both HWNDs are owned by the isolated fixture thread. Park the pointer inside
    // the fixture's ordinary edit rather than over the button. Replace only that button's
    // procedure and retain the original for every message.
    unsafe {
        let mut point = POINT { x: 34, y: 24 };
        assert!(ClientToScreen(window, &mut point).as_bool());
        assert_eq!(GetAncestor(WindowFromPoint(point), GA_ROOT), window);
        SetCursorPos(point.x, point.y).unwrap();
        let procedure = GetWindowLongPtrW(button, GWLP_WNDPROC);
        assert_ne!(procedure, 0);
        SetWindowLongPtrW(button, GWLP_USERDATA, procedure);
        assert_ne!(
            SetWindowLongPtrW(button, GWLP_WNDPROC, window_proc as *const () as isize),
            0
        );
    }
}

unsafe extern "system" fn window_proc(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    // SAFETY: The fixture retained the original procedure in this test-only button. Only a
    // driver-tagged Win32 message can trigger the single mutation of this fixture control.
    unsafe {
        let original: WNDPROC = std::mem::transmute(GetWindowLongPtrW(window, GWLP_USERDATA));
        let mutate = TRIGGER.get() == Some(message) && GetMessageExtraInfo().0 == SYNTHETIC;
        if mutate {
            TRIGGER.set(None);
        }
        let done = CallWindowProcW(original, window, message, w, l);
        if mutate {
            let _ = SetWindowPos(
                window,
                None,
                184,
                112,
                0,
                0,
                SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOSIZE,
            );
        }
        done
    }
}
