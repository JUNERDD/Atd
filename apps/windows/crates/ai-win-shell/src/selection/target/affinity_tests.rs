use super::*;
use windows::{
    Win32::{
        Foundation::COLORREF,
        UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, GetWindowDisplayAffinity, LWA_ALPHA,
            SetLayeredWindowAttributes, SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE, WDA_NONE,
            WINDOW_EX_STYLE, WS_EX_LAYERED, WS_OVERLAPPEDWINDOW,
        },
    },
    core::w,
};

struct Window(HWND);
impl Window {
    fn open(style: WINDOW_EX_STYLE) -> Self {
        // SAFETY: Native built-in class with an empty fixture document, owned by this thread.
        Self(unsafe {
            CreateWindowExW(
                style,
                w!("EDIT"),
                w!(""),
                WS_OVERLAPPEDWINDOW,
                0,
                0,
                180,
                80,
                None,
                None,
                None,
                None,
            )
            .unwrap()
        })
    }
}
impl Drop for Window {
    fn drop(&mut self) {
        // SAFETY: Destroy the test thread's own top-level window.
        let _ = unsafe { DestroyWindow(self.0) };
    }
}

#[test]
#[ignore = "requires a native Windows desktop with DWM composition"]
fn native_window_display_protection_matrix() {
    let ordinary = Window::open(WINDOW_EX_STYLE::default());
    let mut reported = u32::MAX;
    // SAFETY: This fixture owns the non-layered HWND and the writable affinity slot.
    let response = unsafe { GetWindowDisplayAffinity(ordinary.0, &mut reported) };
    eprintln!("ordinary Win32 Edit affinity = {response:?}, value = {reported}");
    match response {
        Ok(()) if reported == WDA_NONE.0 => assert_eq!(display_protection(ordinary.0), Ok(())),
        Ok(()) => assert_eq!(display_protection(ordinary.0), Err(Failure::Protected)),
        Err(_) => assert_eq!(
            display_protection(ordinary.0),
            Err(Failure::DisplayProtectionUnavailable)
        ),
    }
    let layered = Window::open(WS_EX_LAYERED);
    // SAFETY: Both operations change only the synthetic test window.
    unsafe {
        SetLayeredWindowAttributes(layered.0, COLORREF(0), 255, LWA_ALPHA).unwrap();
        SetWindowDisplayAffinity(layered.0, WDA_NONE).unwrap();
        assert_eq!(display_protection(layered.0), Ok(()));
        SetWindowDisplayAffinity(layered.0, WDA_EXCLUDEFROMCAPTURE).unwrap();
    }
    assert_eq!(display_protection(layered.0), Err(Failure::Protected));
    assert_eq!(
        display_protection(HWND::default()),
        Err(Failure::DisplayProtectionUnavailable)
    );
}
