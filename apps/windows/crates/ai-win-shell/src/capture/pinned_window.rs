use super::{
    editor::{
        canvas::Canvas,
        window::{Kind, Window},
    },
    texture::Pixels,
};
use crate::capabilities::surfaces::hotkeys::keyboard_handoff::on_input_desktop;
use ai_win_core::localization::Locale;
use std::{
    cell::{Cell, RefCell},
    ptr,
};
use windows::{
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM},
        Graphics::Gdi::InvalidateRect,
        UI::WindowsAndMessaging::*,
    },
    core::w,
};

/// A single observable image window owned by the initiating renderer document. It neither
/// reopens a source nor exposes a navigation or bridge channel.
pub(super) struct PinnedWindow {
    window: Window,
    state: Box<Pin>,
}

struct Pin {
    live: Cell<bool>,
    pixels: Pixels,
    canvas: RefCell<Canvas>,
}

impl PinnedWindow {
    pub fn open(owner: HWND, pixels: Pixels, locale: Locale) -> Result<Self, String> {
        let area = u64::from(pixels.width) * u64::from(pixels.height);
        if area == 0
            || area > 32_000_000
            || area * 4 != pixels.bgra.len() as u64
            || owner.is_invalid()
            || !on_input_desktop()
        {
            return Err("The pinned image is unavailable.".into());
        }
        let scale = (460.0 / f64::from(pixels.width))
            .min(360.0 / f64::from(pixels.height))
            .min(1.0);
        let kind = Kind {
            class: w!("AtdPinnedScreenshot"),
            procedure: Some(receive),
            extended: WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST,
            style: WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_THICKFRAME,
            width: (f64::from(pixels.width) * scale).round() as i32 + 24,
            height: (f64::from(pixels.height) * scale).round() as i32 + 44,
        };
        let state = Box::new(Pin {
            live: Cell::new(true),
            pixels,
            canvas: RefCell::default(),
        });
        let title = if locale == Locale::SimplifiedChinese {
            "截图贴图"
        } else {
            "Pinned screenshot"
        };
        let window = Window::open(title, owner, ptr::from_ref(state.as_ref()).cast(), kind)?;
        window.show(false);
        Ok(Self { window, state })
    }

    pub fn closed(&self) -> bool {
        !self.state.live.get() || !on_input_desktop()
    }
}

impl Drop for PinnedWindow {
    fn drop(&mut self) {
        if self.state.live.get() {
            self.window.close();
        } else {
            self.window.hwnd = HWND::default();
        }
    }
}

unsafe extern "system" fn receive(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if msg == WM_NCCREATE {
        // SAFETY: The creator retains the boxed Pin until its native window has closed.
        let data = unsafe { &*(lp.0 as *const CREATESTRUCTW) };
        // SAFETY: The pinned preview owns the box until this window is destroyed.
        unsafe {
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, data.lpCreateParams as isize);
        }
        return LRESULT(1);
    }
    // SAFETY: The owned native window stores its immutable Pin address until NCDESTROY.
    if let Some(pin) = unsafe { (GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const Pin).as_ref() } {
        match msg {
            WM_PAINT => {
                pin.canvas.borrow_mut().paint_image(hwnd, &pin.pixels);
                return LRESULT(0);
            }
            WM_ERASEBKGND => return LRESULT(1),
            WM_MOUSEACTIVATE => return LRESULT(MA_NOACTIVATE as isize),
            WM_NCHITTEST => {
                // SAFETY: The default procedure computes hit-testing for this window.
                let hit = unsafe { DefWindowProcW(hwnd, msg, wp, lp) };
                return if hit.0 == HTCLIENT as isize {
                    LRESULT(HTCAPTION as isize)
                } else {
                    hit
                };
            }
            WM_SETCURSOR if lp.0 as u16 == HTCAPTION as u16 => {
                // SAFETY: The caption moves only this pinned image; native edge resizing keeps
                // its own standard cursors.
                unsafe {
                    if let Ok(cursor) = LoadCursorW(None, IDC_SIZEALL) {
                        SetCursor(Some(cursor));
                        return LRESULT(1);
                    }
                }
            }
            WM_MOUSEWHEEL => {
                zoom(hwnd, (wp.0 >> 16) as u16 as i16);
                return LRESULT(0);
            }
            WM_SIZE => {
                // SAFETY: Windows will repaint the same owned, live window.
                let _ = unsafe { InvalidateRect(Some(hwnd), None, false) };
                return LRESULT(0);
            }
            WM_NCDESTROY => {
                pin.live.set(false);
                // SAFETY: Release the borrowed pointer before the owner can drop its state.
                unsafe {
                    SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
                }
            }
            _ => {}
        }
    }
    // SAFETY: The original Win32 message is forwarded to its own window procedure.
    unsafe { DefWindowProcW(hwnd, msg, wp, lp) }
}

fn zoom(hwnd: HWND, delta: i16) {
    let mut r = RECT::default();
    // SAFETY: The owned pinned HWND stays live through this synchronous resize.
    unsafe {
        if delta == 0 || GetWindowRect(hwnd, &mut r).is_err() {
            return;
        }
        let Some(monitor) = crate::win32::windows::monitor_at_cursor() else {
            return;
        };
        let factor = if delta > 0 { 1.12 } else { 0.89 };
        let w = (f64::from(r.right - r.left) * factor).round() as i32;
        let h = (f64::from(r.bottom - r.top) * factor).round() as i32;
        let w = w.clamp(100, monitor.work.width.max(100));
        let h = h.clamp(86, monitor.work.height.max(86));
        let _ = SetWindowPos(
            hwnd,
            None,
            0,
            0,
            w,
            h,
            SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOZORDER,
        );
    }
}
