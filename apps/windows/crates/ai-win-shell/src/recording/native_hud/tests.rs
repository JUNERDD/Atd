use super::*;
use windows::Win32::Graphics::Gdi::UpdateWindow;

struct Owner(HWND);

impl Drop for Owner {
    fn drop(&mut self) {
        // SAFETY: The test owns this unshown HWND on its current thread.
        let _ = unsafe { DestroyWindow(self.0) };
    }
}

#[test]
#[ignore = "requires an interactive Windows desktop and a working Direct2D target"]
fn the_native_countdown_paints_without_activation_and_routes_cancel() {
    // SAFETY: This synthetic hidden owner has no product state, inputs, or capture source.
    let owner = Owner(unsafe {
        CreateWindowExW(
            WS_EX_TOOLWINDOW,
            w!("STATIC"),
            w!("HUD fixture"),
            WS_POPUP,
            0,
            0,
            40,
            40,
            None,
            None,
            None,
            None,
        )
        .unwrap()
    });
    let hud = Hud::open(owner.0, Locale::English, Frame::Countdown(3)).unwrap();
    let hwnd = hud.window.hwnd();
    let mut rect = RECT::default();
    // SAFETY: The fixture owns this live HUD on the thread that created it.
    let (dpi, style, affinity) = unsafe {
        let _ = UpdateWindow(hwnd);
        GetClientRect(hwnd, &mut rect).unwrap();
        let mut affinity = 0;
        let reported = GetWindowDisplayAffinity(hwnd, &mut affinity)
            .ok()
            .map(|()| affinity);
        (
            GetDpiForWindow(hwnd).max(96),
            GetWindowLongPtrW(hwnd, GWL_EXSTYLE),
            reported,
        )
    };
    assert!(hud.ready());
    assert_eq!(
        style & WS_EX_NOACTIVATE.0 as isize,
        WS_EX_NOACTIVATE.0 as isize
    );
    if let Some(affinity) = affinity {
        assert_eq!(affinity, WDA_EXCLUDEFROMCAPTURE.0);
    }
    hud.present(Frame::Countdown(2)).unwrap();
    assert!(!hud.ready());
    let [_, cancel] = layout::buttons(dpi_geometry::Rect::from(rect), dpi);
    let at = LPARAM(((cancel.y + 1) as isize) << 16 | (cancel.x + 1) as isize);
    // SAFETY: Exercise the real mouse handler only for this synthetic countdown HWND.
    unsafe {
        let _ = UpdateWindow(hwnd);
        let _ = SendMessageW(hwnd, WM_LBUTTONDOWN, None, Some(at));
        let _ = SendMessageW(hwnd, WM_LBUTTONUP, None, Some(at));
    }
    assert_eq!(hud.take_action(), Some(1));
    assert_eq!(hud.take_action(), None);
}
