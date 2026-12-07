use std::ptr::null;
use windows::{
    Win32::{
        Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM},
        System::{LibraryLoader::GetModuleHandleW, Threading::GetCurrentThreadId},
        UI::WindowsAndMessaging::*,
    },
    core::{PCWSTR, w},
};

pub(super) const RESET: u32 = WM_APP + 3;
const CLASS: PCWSTR = w!("AtdShortcutWorker");

/// A hidden top-level window receives broadcast power transitions on the hook thread.
/// Message-only windows do not receive these broadcasts.
pub(super) struct Monitor {
    hwnd: HWND,
    instance: HINSTANCE,
}

impl Monitor {
    pub fn open() -> Option<Self> {
        // SAFETY: Both strings are static. No window-specific pointer is retained.
        unsafe {
            let instance = HINSTANCE(GetModuleHandleW(None).ok()?.0);
            let class = WNDCLASSW {
                hInstance: instance,
                lpszClassName: CLASS,
                lpfnWndProc: Some(receive),
                ..Default::default()
            };
            if RegisterClassW(&class) == 0 {
                return None;
            }
            let mut monitor = Self {
                hwnd: HWND::default(),
                instance,
            };
            monitor.hwnd = CreateWindowExW(
                WINDOW_EX_STYLE::default(),
                CLASS,
                w!(""),
                WS_POPUP,
                0,
                0,
                0,
                0,
                None,
                None,
                Some(instance),
                Some(null()),
            )
            .ok()?;
            Some(monitor)
        }
    }
}

impl Drop for Monitor {
    fn drop(&mut self) {
        // SAFETY: The window and class were created and are destroyed by the same thread.
        unsafe {
            if !self.hwnd.is_invalid() {
                let _ = DestroyWindow(self.hwnd);
            }
            let _ = UnregisterClassW(CLASS, Some(self.instance));
        }
    }
}

unsafe extern "system" fn receive(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if msg == WM_POWERBROADCAST {
        if matches!(
            wparam.0 as u32,
            PBT_APMSUSPEND | PBT_APMRESUMEAUTOMATIC | PBT_APMRESUMESUSPEND
        ) {
            // SAFETY: The worker handles RESET after this callback; there is no data pointer.
            let _ = unsafe { PostThreadMessageW(GetCurrentThreadId(), RESET, wparam, LPARAM(0)) };
        }
        return LRESULT(1);
    }
    // SAFETY: Ordinary windows messages are dispatched to their original HWND.
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}
