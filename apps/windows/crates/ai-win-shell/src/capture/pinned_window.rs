mod controls;
mod image;

use super::{
    editor::{
        canvas::Canvas,
        window::{Kind, Window},
    },
    texture::Pixels,
};
use crate::capabilities::surfaces::hotkeys::keyboard_handoff::on_input_desktop;
use crate::win32::{
    SystemAppearance,
    dpi_geometry::{constrain, pixels},
    windows::{monitor_at_cursor, monitor_of},
};
use ai_win_core::localization::Locale;
use std::{
    cell::{Cell, RefCell},
    ptr,
};
use windows::{
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM},
        System::SystemServices::MK_CONTROL,
        UI::{HiDpi::GetDpiForWindow, WindowsAndMessaging::*},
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
    locale: Locale,
    alpha: Cell<controls::Opacity>,
    appearance: RefCell<SystemAppearance>,
    zoom: Cell<i32>,
    dpi: Cell<u32>,
    image: Cell<HWND>,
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
        let dpi = monitor_at_cursor()
            .ok_or("No Windows display is available.")?
            .dpi;
        let kind = Kind {
            class: w!("AtdPinnedScreenshot"),
            procedure: Some(receive),
            extended: WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST | WS_EX_LAYERED,
            style: WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_THICKFRAME,
            width: crate::win32::dpi_geometry::pixels(
                (f64::from(pixels.width) * scale + 24.0).max(240.0),
                dpi,
            ),
            height: crate::win32::dpi_geometry::pixels(
                f64::from(pixels.height) * scale + 62.0,
                dpi,
            ),
        };
        let state = Box::new(Pin {
            live: Cell::new(true),
            pixels,
            canvas: RefCell::default(),
            locale,
            alpha: Cell::default(),
            appearance: RefCell::new(SystemAppearance::read()),
            zoom: Cell::new(0),
            dpi: Cell::new(dpi),
            image: Cell::default(),
        });
        let window = Window::open(
            &controls::title(locale, 100),
            owner,
            ptr::from_ref(state.as_ref()).cast(),
            kind,
        )?;
        controls::apply(window.hwnd, locale, 100).map_err(|e| e.to_string())?;
        let mut affinity = 0;
        // SAFETY: Verify capture exclusion on the actual layered, still hidden HWND.
        unsafe { GetWindowDisplayAffinity(window.hwnd, &mut affinity) }
            .map_err(|e| e.to_string())?;
        if affinity != WDA_EXCLUDEFROMCAPTURE.0 {
            return Err("Windows could not exclude the pinned image from capture.".into());
        }
        let image = image::open(window.hwnd, &state)?;
        state.image.set(image);
        image::layout(window.hwnd, image);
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
                image::paint_footer(
                    hwnd,
                    controls::instructions(pin.locale),
                    &pin.appearance.borrow(),
                );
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
                let delta = (wp.0 >> 16) as u16 as i16;
                if wp.0 & MK_CONTROL.0 as usize != 0 {
                    pin.change_alpha(hwnd, delta);
                } else {
                    let mut remainder = pin.zoom.get();
                    let steps = controls::wheel_steps(&mut remainder, delta);
                    pin.zoom.set(remainder);
                    if steps != 0 {
                        resize(hwnd, 1.12_f64.powi(steps));
                    }
                }
                return LRESULT(0);
            }
            WM_SETTINGCHANGE | WM_THEMECHANGED | WM_SYSCOLORCHANGE => pin.update_appearance(hwnd),
            WM_DPICHANGED => {
                // SAFETY: DPI is queried from our live HWND; no caller-supplied pointer is read.
                let dpi = unsafe { GetDpiForWindow(hwnd) }.max(96);
                let previous = pin.dpi.replace(dpi).max(96);
                if dpi != previous {
                    resize(hwnd, f64::from(dpi) / f64::from(previous));
                }
                image::layout(hwnd, pin.image.get());
                return LRESULT(0);
            }
            WM_DISPLAYCHANGE => resize(hwnd, 1.0),
            WM_SIZE => {
                image::layout(hwnd, pin.image.get());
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

impl Pin {
    fn change_alpha(&self, hwnd: HWND, delta: i16) {
        let mut next = self.alpha.get();
        next.turn(delta);
        let appearance = self.appearance.borrow();
        let forced = appearance.reduce_transparency || appearance.high_contrast;
        if controls::apply(hwnd, self.locale, next.effective(forced)).is_ok() {
            self.alpha.set(next);
        }
    }

    fn update_appearance(&self, hwnd: HWND) {
        self.appearance.replace(SystemAppearance::read());
        self.change_alpha(hwnd, 0);
    }
}

fn resize(hwnd: HWND, factor: f64) {
    let mut frame = RECT::default();
    // SAFETY: All measurements and changes refer to the owned pinned HWND.
    unsafe {
        if GetWindowRect(hwnd, &mut frame).is_err() {
            return;
        }
        let Some(monitor) = monitor_of(hwnd).or_else(monitor_at_cursor) else {
            return;
        };
        let mut bounds = crate::win32::dpi_geometry::Rect::from(frame);
        bounds.width =
            ((f64::from(bounds.width) * factor).round() as i32).max(pixels(216.0, monitor.dpi));
        bounds.height =
            ((f64::from(bounds.height) * factor).round() as i32).max(pixels(100.0, monitor.dpi));
        let bounds = constrain(monitor.work, bounds);
        let _ = SetWindowPos(
            hwnd,
            None,
            bounds.x,
            bounds.y,
            bounds.width,
            bounds.height,
            SWP_NOACTIVATE | SWP_NOZORDER,
        );
    }
}
