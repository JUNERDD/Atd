use windows::Win32::{
    Foundation::HWND,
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
