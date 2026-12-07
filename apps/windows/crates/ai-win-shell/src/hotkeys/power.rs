use crate::win32::native_window::{NativeWindow, Spec};
use windows::{
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, WPARAM},
        System::Threading::GetCurrentThreadId,
        UI::WindowsAndMessaging::*,
    },
    core::{PCWSTR, w},
};

pub(super) const RESET: u32 = WM_APP + 3;
const CLASS: PCWSTR = w!("AtdShortcutWorker");

/// A hidden top-level window receives broadcast power transitions on the hook thread.
/// Message-only windows do not receive these broadcasts.
pub(super) struct Monitor {
    _window: NativeWindow,
}

impl Monitor {
    pub fn open() -> Option<Self> {
        // SAFETY: Class name and WNDPROC are static; no window-specific pointer is passed.
        unsafe {
            NativeWindow::create(Spec {
                class: CLASS,
                class_style: WNDCLASS_STYLES::default(),
                procedure: Some(receive),
                cursor: false,
                black_background: false,
                extended: WINDOW_EX_STYLE::default(),
                style: WS_POPUP,
                title: "",
                x: 0,
                y: 0,
                width: 0,
                height: 0,
                parent: None,
                param: None,
                exclude_from_capture: false,
            })
        }
        .ok()
        .map(|_window| Self { _window })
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
