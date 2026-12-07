use windows::Win32::{
    Foundation::{HWND, RECT},
    Graphics::{
        Dwm::{DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute},
        Gdi::{GetMonitorInfoW, MONITOR_DEFAULTTONULL, MONITORINFO, MonitorFromWindow},
    },
    System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
    UI::Shell::{IVirtualDesktopManager, VirtualDesktopManager},
};

pub(super) fn manager() -> Option<IVirtualDesktopManager> {
    // SAFETY: The caller owns a COM apartment.
    unsafe { CoCreateInstance(&VirtualDesktopManager, None, CLSCTX_INPROC_SERVER).ok() }
}

pub(crate) fn on_active(manager: Option<&IVirtualDesktopManager>, hwnd: HWND) -> Option<bool> {
    // SAFETY: The held COM interface belongs to the current apartment and hwnd is a Win32 handle.
    unsafe {
        manager?
            .IsWindowOnCurrentVirtualDesktop(hwnd)
            .ok()
            .map(|current| current.as_bool())
    }
}

pub(super) fn is_full_screen(hwnd: HWND) -> bool {
    let mut monitor = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    let mut rect = RECT::default();
    // SAFETY: Both output buffers are initialized and exactly match the requested structures.
    // A maximized window normally meets rcWork; a window filling the actual display meets rcMonitor.
    unsafe {
        let display = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONULL);
        GetMonitorInfoW(display, &mut monitor).as_bool()
            && DwmGetWindowAttribute(
                hwnd,
                DWMWA_EXTENDED_FRAME_BOUNDS,
                (&raw mut rect).cast(),
                size_of::<RECT>() as u32,
            )
            .is_ok()
            && rect == monitor.rcMonitor
    }
}
