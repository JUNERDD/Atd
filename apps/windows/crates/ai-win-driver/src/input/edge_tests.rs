use super::*;
use windows::{
    Win32::{
        Graphics::Gdi::ClientToScreen,
        UI::{Input::KeyboardAndMouse::SetFocus, WindowsAndMessaging::*},
    },
    core::{PCWSTR, w},
};

struct Window(HWND);

impl Drop for Window {
    fn drop(&mut self) {
        // SAFETY: The test owns this root and drops it on the thread that created it.
        let _ = unsafe { DestroyWindow(self.0) };
    }
}

fn window() -> Window {
    // SAFETY: The fixture creates and owns an ordinary window on the attended test desktop.
    Window(unsafe {
        CreateWindowExW(
            WS_EX_APPWINDOW,
            w!("STATIC"),
            w!("Atd foreground input edge fixture"),
            WS_VISIBLE | WS_OVERLAPPEDWINDOW,
            90,
            90,
            420,
            250,
            None,
            None,
            None,
            None,
        )
        .unwrap()
    })
}

fn edit(root: HWND, label: PCWSTR, x: i32) -> HWND {
    // SAFETY: The ordinary child belongs to the fixture root on the current thread.
    unsafe {
        CreateWindowExW(
            WINDOW_EX_STYLE(0),
            w!("EDIT"),
            label,
            WS_VISIBLE | WS_CHILD | WS_TABSTOP,
            x,
            20,
            120,
            28,
            Some(root),
            None,
            None,
            None,
        )
        .unwrap()
    }
}

#[test]
#[ignore = "requires an attended Windows desktop for the fixture-owned window"]
fn native_send_edge_rejects_same_window_focus_and_layout_changes() {
    let root = window();
    let first = edit(root.0, w!("First ordinary field"), 14);
    let second = edit(root.0, w!("Second ordinary field"), 180);
    let pid = std::process::id();
    let point = unsafe {
        // SAFETY: Make only the fixture root and ordinary child active; no input is injected.
        let _ = SetForegroundWindow(root.0);
        let _ = SetFocus(Some(first));
        let mut point = POINT { x: 50, y: 30 };
        assert!(ClientToScreen(root.0, &mut point).as_bool());
        point
    };
    assert_eq!(Destination::Keyboard.current(root.0).unwrap(), first);
    let proof = Control::read(first, root.0, pid).unwrap();
    proof
        .require_match(&Destination::Keyboard, root.0, pid)
        .unwrap();
    // SAFETY: Change focus without leaving the same fixture-owned foreground window.
    unsafe {
        let _ = SetFocus(Some(second));
    }
    assert_eq!(Destination::Keyboard.current(root.0).unwrap(), second);
    assert_eq!(
        proof
            .require_match(&Destination::Keyboard, root.0, pid)
            .unwrap_err()
            .code,
        Code::StaleElement
    );

    let pointer = Destination::Pointer {
        point,
        cursor: false,
    };
    proof.require_match(&pointer, root.0, pid).unwrap();
    // SAFETY: Move only the fixture's original child, keeping the point inside that same HWND.
    unsafe {
        SetWindowPos(
            first,
            None,
            18,
            22,
            0,
            0,
            SWP_NOACTIVATE | SWP_NOSIZE | SWP_NOZORDER,
        )
        .unwrap();
    }
    assert_eq!(pointer.current(root.0).unwrap(), first);
    assert_eq!(
        proof.require_match(&pointer, root.0, pid).unwrap_err().code,
        Code::StaleElement
    );
}
