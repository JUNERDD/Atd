pub(crate) use super::board::Mark;
use std::{cell::Cell, time::Instant};
use windows::{
    Win32::{
        Foundation::*,
        Graphics::{
            Direct2D::{Common::*, *},
            Gdi::*,
        },
        System::LibraryLoader::GetModuleHandleW,
        UI::WindowsAndMessaging::*,
    },
    core::{Result, w},
};

pub(super) struct Pointer {
    hwnd: Cell<HWND>,
    last: Cell<Option<Instant>>,
}
impl Pointer {
    pub fn new() -> Self {
        Self {
            hwnd: Cell::default(),
            last: Cell::default(),
        }
    }
    fn hide(&self) {
        let hwnd = self.hwnd.get();
        if !hwnd.is_invalid() {
            // SAFETY: STA-owned transparent overlay.
            unsafe {
                let _ = ShowWindow(hwnd, SW_HIDE);
            }
        }
        self.last.set(None);
    }

    pub fn draw(&self, mark: Option<&Mark>) {
        let Some(mark) = mark.filter(|m| Instant::now() < m.until) else {
            self.hide();
            return;
        };
        if self.last.get() == Some(mark.until) {
            return;
        }
        self.hide();
        let rect = mark.rect;
        if ![rect.x, rect.y, rect.width, rect.height]
            .iter()
            .all(|n| n.is_finite())
            || !(1.0..=8192.0).contains(&rect.width)
            || !(1.0..=8192.0).contains(&rect.height)
        {
            return;
        }
        // SAFETY: owned top-level HWND is transparent to hits and cannot activate or take input.
        unsafe {
            let mut hwnd = self.hwnd.get();
            if hwnd.is_invalid() {
                let Ok(instance) = GetModuleHandleW(None) else {
                    return;
                };
                let class = w!("AtdComputerActivityPointer");
                let wc = WNDCLASSW {
                    lpfnWndProc: Some(pointer_proc),
                    hInstance: instance.into(),
                    lpszClassName: class,
                    ..Default::default()
                };
                RegisterClassW(&wc);
                let Ok(win) = CreateWindowExW(
                    WS_EX_LAYERED
                        | WS_EX_TOPMOST
                        | WS_EX_NOACTIVATE
                        | WS_EX_TRANSPARENT
                        | WS_EX_TOOLWINDOW,
                    class,
                    w!("Atd"),
                    WS_POPUP,
                    0,
                    0,
                    1,
                    1,
                    None,
                    None,
                    Some(instance.into()),
                    None,
                ) else {
                    return;
                };
                hwnd = win;
                if SetLayeredWindowAttributes(win, COLORREF(0x00ff00ff), 255, LWA_COLORKEY).is_err()
                    || SetWindowDisplayAffinity(win, WDA_EXCLUDEFROMCAPTURE).is_err()
                {
                    let _ = DestroyWindow(win);
                    return;
                }
                self.hwnd.set(win);
            }
            let width = (rect.width.ceil() as i32 + 4).max(110);
            let height = rect.height.ceil() as i32 + 24;
            if SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                (rect.x as i32).saturating_sub(2),
                (rect.y as i32).saturating_sub(2),
                width,
                height,
                SWP_NOACTIVATE,
            )
            .is_err()
            {
                return;
            }
            if paint(hwnd, mark, width as u32, height as u32).is_ok() {
                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                self.last.set(Some(mark.until));
            }
        }
    }
}
impl Drop for Pointer {
    fn drop(&mut self) {
        if !self.hwnd.get().is_invalid() {
            // SAFETY: only the owning STA destroys this HWND.
            unsafe {
                let _ = DestroyWindow(self.hwnd.get());
            }
        }
    }
}
unsafe extern "system" fn pointer_proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match msg {
        WM_NCHITTEST => LRESULT(HTTRANSPARENT as isize),
        WM_MOUSEACTIVATE => LRESULT(MA_NOACTIVATE as isize),
        _ => {
            // SAFETY: ordinary window procedure arguments supplied by Windows.
            unsafe { DefWindowProcW(hwnd, msg, w, l) }
        }
    }
}
fn paint(hwnd: HWND, mark: &Mark, w: u32, h: u32) -> Result<()> {
    // SAFETY: all Direct2D resources live on the HWND's STA; the compositor keys out the magenta background.
    unsafe {
        let factory: ID2D1Factory = D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)?;
        let rt = factory.CreateHwndRenderTarget(
            &D2D1_RENDER_TARGET_PROPERTIES {
                dpiX: 96.,
                dpiY: 96.,
                ..Default::default()
            },
            &D2D1_HWND_RENDER_TARGET_PROPERTIES {
                hwnd,
                pixelSize: D2D_SIZE_U {
                    width: w,
                    height: h,
                },
                ..Default::default()
            },
        )?;
        let coral = D2D1_COLOR_F {
            r: 0.98,
            g: 0.37,
            b: 0.23,
            a: 1.,
        };
        let brush = rt.CreateSolidColorBrush(&coral, None)?;
        rt.BeginDraw();
        rt.Clear(Some(&D2D1_COLOR_F {
            r: 1.,
            g: 0.,
            b: 1.,
            a: 1.,
        }));
        let right = mark.rect.width as f32 + 2.;
        let bottom = mark.rect.height as f32 + 2.;
        rt.DrawRoundedRectangle(
            &D2D1_ROUNDED_RECT {
                rect: D2D_RECT_F {
                    left: 2.,
                    top: 2.,
                    right,
                    bottom,
                },
                radiusX: 4.,
                radiusY: 4.,
            },
            &brush,
            2.,
            None,
        );
        if let Some(direction) = mark.direction.as_deref() {
            let mid_x = (2. + right) / 2.;
            let mid_y = (2. + bottom) / 2.;
            let rect = match direction {
                "up" | "down" => {
                    let y = if direction == "up" { 4. } else { bottom - 5. };
                    D2D_RECT_F {
                        left: (mid_x - 14.).max(4.),
                        top: y,
                        right: (mid_x + 14.).min(right - 2.),
                        bottom: y + 3.,
                    }
                }
                "left" | "right" => {
                    let x = if direction == "left" { 4. } else { right - 5. };
                    D2D_RECT_F {
                        left: x,
                        top: (mid_y - 14.).max(4.),
                        right: x + 3.,
                        bottom: (mid_y + 14.).min(bottom - 2.),
                    }
                }
                _ => D2D_RECT_F::default(),
            };
            if rect.right > rect.left && rect.bottom > rect.top {
                rt.FillRectangle(&rect, &brush);
            }
        }
        rt.EndDraw(None, None)?;
        let dc = GetDC(Some(hwnd));
        if !dc.is_invalid() {
            SetBkColor(dc, COLORREF(0x00345ac9));
            SetTextColor(dc, COLORREF(0x00ffffff));
            let mut label = format!("Atd  {}", mark.label)
                .encode_utf16()
                .collect::<Vec<_>>();
            let mut area = RECT {
                left: 5,
                top: bottom as i32 + 2,
                right: w as i32,
                bottom: h as i32,
            };
            DrawTextW(dc, &mut label, &mut area, DT_SINGLELINE | DT_END_ELLIPSIS);
            ReleaseDC(Some(hwnd), dc);
        }
        Ok(())
    }
}
