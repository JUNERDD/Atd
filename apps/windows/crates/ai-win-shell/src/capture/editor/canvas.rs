use super::history::{Point, Region};
use crate::capabilities::surfaces::capture::texture::Pixels;
use std::mem::size_of;
use windows::Win32::{
    Foundation::{COLORREF, HWND, RECT},
    Graphics::{
        Direct2D::{Common::*, *},
        Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM,
        Gdi::*,
    },
    UI::WindowsAndMessaging::GetClientRect,
};

const SURFACE: COLORREF = COLORREF(0x00202020);
const CAPSULE: COLORREF = COLORREF(0x00282828);

#[derive(Default)]
pub(in crate::capabilities::surfaces::capture) struct Canvas {
    drawing: Option<ID2D1HwndRenderTarget>,
    view: RECT,
}

impl Canvas {
    pub(in crate::capabilities::surfaces::capture) fn paint_image(
        &mut self,
        hwnd: HWND,
        pixels: &Pixels,
    ) {
        self.paint(hwnd, Some(pixels), 0, None, None);
    }

    pub(super) fn paint(
        &mut self,
        hwnd: HWND,
        pixels: Option<&Pixels>,
        bottom: i32,
        tools: Option<RECT>,
        crop: Option<Region>,
    ) {
        let client = area(hwnd);
        self.view = pixels.map_or_else(RECT::default, |pixels| fit(client, pixels, bottom));
        let d2d = self.render(hwnd, client, pixels);
        let mut ps = PAINTSTRUCT::default();
        // SAFETY: WM_PAINT owns one BeginPaint/EndPaint pair. GDI uses the bounded photo buffer
        // as a compatibility path if the Direct2D device is temporarily unavailable.
        unsafe {
            let dc = BeginPaint(hwnd, &mut ps);
            if d2d.is_err() {
                self.drawing.take();
                fill(dc, client, SURFACE);
                if let Some(photo) = pixels {
                    blit(dc, photo, self.view);
                }
            }
            if let Some(tools) = tools {
                rounded(dc, tools, CAPSULE, (tools.bottom - tools.top).max(2));
            }
            if let Some(crop) = crop {
                let preview = RECT {
                    left: crop.low.x,
                    top: crop.low.y,
                    right: crop.high.x,
                    bottom: crop.high.y,
                };
                let brush = CreateSolidBrush(COLORREF(0x00ff9f45));
                if !brush.is_invalid() {
                    FrameRect(dc, &preview, brush);
                    let _ = DeleteObject(HGDIOBJ(brush.0));
                }
            }
            let _ = EndPaint(hwnd, &ps);
        }
    }

    fn render(
        &mut self,
        hwnd: HWND,
        client: RECT,
        pixels: Option<&Pixels>,
    ) -> windows::core::Result<()> {
        let size = D2D_SIZE_U {
            width: client.right.max(1) as u32,
            height: client.bottom.max(1) as u32,
        };
        // SAFETY: The STA owns this HWND and render target. The synchronous bitmap creation copies
        // a validated, packed BGRA raster. Target DPI is 96 so all coordinates are client pixels.
        unsafe {
            if self.drawing.is_none() {
                let factory: ID2D1Factory =
                    D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)?;
                let props = D2D1_RENDER_TARGET_PROPERTIES {
                    dpiX: 96.0,
                    dpiY: 96.0,
                    ..Default::default()
                };
                let hwnd_props = D2D1_HWND_RENDER_TARGET_PROPERTIES {
                    hwnd,
                    pixelSize: size,
                    presentOptions: D2D1_PRESENT_OPTIONS_NONE,
                };
                self.drawing = Some(factory.CreateHwndRenderTarget(&props, &hwnd_props)?);
            }
            let target = self.drawing.as_ref().expect("Direct2D target");
            if target.GetPixelSize() != size {
                target.Resize(&size)?;
            }
            let bitmap = pixels
                .map(|p| {
                    let props = D2D1_BITMAP_PROPERTIES {
                        pixelFormat: D2D1_PIXEL_FORMAT {
                            format: DXGI_FORMAT_B8G8R8A8_UNORM,
                            alphaMode: D2D1_ALPHA_MODE_IGNORE,
                        },
                        dpiX: 96.0,
                        dpiY: 96.0,
                    };
                    target.CreateBitmap(
                        D2D_SIZE_U {
                            width: p.width,
                            height: p.height,
                        },
                        Some(p.bgra.as_ptr().cast()),
                        p.width * 4,
                        &props,
                    )
                })
                .transpose()?;
            target.BeginDraw();
            target.Clear(Some(&D2D1_COLOR_F {
                r: 0.125,
                g: 0.125,
                b: 0.125,
                a: 1.0,
            }));
            if let Some(bitmap) = bitmap {
                let rect = D2D_RECT_F {
                    left: self.view.left as f32,
                    top: self.view.top as f32,
                    right: self.view.right as f32,
                    bottom: self.view.bottom as f32,
                };
                target.DrawBitmap(
                    &bitmap,
                    Some(&rect),
                    1.0,
                    D2D1_BITMAP_INTERPOLATION_MODE_LINEAR,
                    None,
                );
            }
            target.EndDraw(None, None)
        }
    }

    pub(super) fn source_at(&self, p: Point, source: Region, outside: bool) -> Option<Point> {
        let v = self.view;
        let width = v.right - v.left;
        let height = v.bottom - v.top;
        if width <= 0
            || height <= 0
            || !outside && (p.x < v.left || p.x >= v.right || p.y < v.top || p.y >= v.bottom)
        {
            return None;
        }
        let x = i64::from((p.x - v.left).clamp(0, width)) * i64::from(source.width())
            / i64::from(width);
        let y = i64::from((p.y - v.top).clamp(0, height)) * i64::from(source.height())
            / i64::from(height);
        Some(Point {
            x: source.low.x + x as i32,
            y: source.low.y + y as i32,
        })
    }

    pub(super) fn screen_at(&self, point: Point, source: Region) -> Point {
        let v = self.view;
        let x = i64::from(point.x - source.low.x) * i64::from(v.right - v.left)
            / i64::from(source.width());
        let y = i64::from(point.y - source.low.y) * i64::from(v.bottom - v.top)
            / i64::from(source.height());
        Point {
            x: v.left + x as i32,
            y: v.top + y as i32,
        }
    }
}

pub(super) fn area(hwnd: HWND) -> RECT {
    let mut zone = RECT::default();
    // SAFETY: The editor owns this live HWND during its window procedure.
    let _ = unsafe { GetClientRect(hwnd, &mut zone) };
    zone
}

fn fit(client: RECT, pixels: &Pixels, bottom: i32) -> RECT {
    let margin = if bottom == 0 { 0 } else { 12 };
    let available_width = (client.right - 2 * margin).max(1);
    let available_height = (client.bottom - bottom - 2 * margin).max(1);
    let scale = (f64::from(available_width) / f64::from(pixels.width))
        .min(f64::from(available_height) / f64::from(pixels.height));
    let w = (f64::from(pixels.width) * scale).round() as i32;
    let h = (f64::from(pixels.height) * scale).round() as i32;
    let x = (client.right - w) / 2;
    let y = (client.bottom - bottom - h) / 2;
    RECT {
        left: x,
        top: y,
        right: x + w,
        bottom: y + h,
    }
}

pub(super) fn bitmap_info(width: i32, height: i32) -> BITMAPINFO {
    BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    }
}

unsafe fn blit(dc: HDC, p: &Pixels, dst: RECT) {
    // SAFETY: The owned byte slice covers every row in the top-down bitmap header.
    unsafe {
        SetStretchBltMode(dc, HALFTONE);
        StretchDIBits(
            dc,
            dst.left,
            dst.top,
            dst.right - dst.left,
            dst.bottom - dst.top,
            0,
            0,
            p.width as i32,
            p.height as i32,
            Some(p.bgra.as_ptr().cast()),
            &bitmap_info(p.width as i32, p.height as i32),
            DIB_RGB_COLORS,
            SRCCOPY,
        );
    }
}

pub(super) unsafe fn fill(dc: HDC, r: RECT, color: COLORREF) {
    // SAFETY: The brush is used only for this synchronous GDI fill and then released.
    unsafe {
        let brush = CreateSolidBrush(color);
        if !brush.is_invalid() {
            FillRect(dc, &r, brush);
            let _ = DeleteObject(HGDIOBJ(brush.0));
        }
    }
}

pub(super) unsafe fn rounded(dc: HDC, r: RECT, color: COLORREF, radius: i32) {
    // SAFETY: Both previous objects are restored before the private brush is deleted.
    unsafe {
        let brush = CreateSolidBrush(color);
        if !brush.is_invalid() {
            let old_brush = SelectObject(dc, HGDIOBJ(brush.0));
            let old_pen = SelectObject(dc, GetStockObject(NULL_PEN));
            let _ = RoundRect(dc, r.left, r.top, r.right, r.bottom, radius, radius);
            SelectObject(dc, old_pen);
            SelectObject(dc, old_brush);
            let _ = DeleteObject(HGDIOBJ(brush.0));
        }
    }
}
