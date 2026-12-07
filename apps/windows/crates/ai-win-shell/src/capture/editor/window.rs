use crate::win32::native_window::{NativeWindow, Spec};
use std::ffi::c_void;
use windows::{
    Win32::{Foundation::HWND, UI::WindowsAndMessaging::*},
    core::PCWSTR,
};

pub(in crate::capture) struct Window {
    pub hwnd: HWND,
    inner: NativeWindow,
}

impl Window {
    pub fn open(title: &str, owner: HWND, ptr: *const c_void, kind: Kind) -> Result<Self, String> {
        let monitor =
            crate::win32::windows::monitor_at_cursor().ok_or("No Windows display is available.")?;
        let work = monitor.work;
        let w = kind.width.min(work.width - 16).max(1);
        let h = kind.height.min(work.height - 16).max(1);
        // SAFETY: Callers pass static class/proc and keep `ptr` alive until after `Window` drops.
        let inner = unsafe {
            NativeWindow::create(Spec {
                class: kind.class,
                class_style: CS_DBLCLKS,
                procedure: kind.procedure,
                cursor: true,
                black_background: true,
                extended: kind.extended,
                style: kind.style,
                title,
                x: work.x + (work.width - w) / 2,
                y: work.y + (work.height - h) / 2,
                width: w,
                height: h,
                parent: Some(owner),
                param: Some(ptr),
                exclude_from_capture: true,
            })?
        };
        Ok(Self {
            hwnd: inner.hwnd(),
            inner,
        })
    }

    pub fn show(&self, activate: bool) {
        self.inner.show(activate);
    }

    pub fn close(&mut self) {
        self.hwnd = HWND::default();
        self.inner.close();
    }
}

pub(in crate::capture) struct Kind {
    pub class: PCWSTR,
    pub procedure: WNDPROC,
    pub extended: WINDOW_EX_STYLE,
    pub style: WINDOW_STYLE,
    pub width: i32,
    pub height: i32,
}
