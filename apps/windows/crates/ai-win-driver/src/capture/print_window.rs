use super::{Pixels, dimensions, unavailable};
use crate::guard::Operation;
use ai_win_driver_kit::DriverFailure;
use std::{ffi::c_void, ptr::NonNull};
use windows::Win32::{
    Foundation::RECT,
    Graphics::Gdi::{
        BI_RGB, BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleDC, CreateDIBSection, DIB_RGB_COLORS,
        DeleteDC, DeleteObject, GdiFlush, HBITMAP, HDC, HGDIOBJ, SelectObject,
    },
    Storage::Xps::{PRINT_WINDOW_FLAGS, PrintWindow},
    UI::WindowsAndMessaging::GetWindowRect,
};

struct Dib {
    dc: HDC,
    bitmap: HBITMAP,
    previous: HGDIOBJ,
    data: NonNull<u8>,
}

impl Dib {
    fn new(width: usize, height: usize) -> Result<Self, DriverFailure> {
        let unavailable = || unavailable("The window capture buffer could not be allocated");
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width as i32,
                biHeight: -(height as i32),
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        // SAFETY: Create a thread-owned DC/DIB. All GDI selections are undone before deleting
        // the bitmap, and the memory remains owned by the bitmap until that point.
        unsafe {
            let dc = CreateCompatibleDC(None);
            if dc.is_invalid() {
                return Err(unavailable());
            }
            let mut bits: *mut c_void = std::ptr::null_mut();
            let Ok(bitmap) = CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0)
            else {
                let _ = DeleteDC(dc);
                return Err(unavailable());
            };
            let Some(data) = NonNull::new(bits.cast()) else {
                let _ = DeleteObject(HGDIOBJ(bitmap.0));
                let _ = DeleteDC(dc);
                return Err(unavailable());
            };
            let previous = SelectObject(dc, HGDIOBJ(bitmap.0));
            if previous.is_invalid() {
                let _ = DeleteObject(HGDIOBJ(bitmap.0));
                let _ = DeleteDC(dc);
                return Err(unavailable());
            }
            Ok(Self {
                dc,
                bitmap,
                previous,
                data,
            })
        }
    }
}

impl Drop for Dib {
    fn drop(&mut self) {
        // SAFETY: All three GDI objects were returned by successful calls on this thread.
        unsafe {
            let _ = SelectObject(self.dc, self.previous);
            let _ = DeleteObject(HGDIOBJ(self.bitmap.0));
            let _ = DeleteDC(self.dc);
        }
    }
}

pub(super) fn window(operation: &Operation<'_>) -> Result<Pixels, DriverFailure> {
    let mut bounds = RECT::default();
    let hwnd = operation.target.hwnd;
    // SAFETY: Query one selected window. Rect stays local and initialized.
    unsafe { GetWindowRect(hwnd, &mut bounds) }
        .map_err(|_| unavailable("Window geometry is unavailable"))?;
    let (width, height) = dimensions(
        bounds.right.saturating_sub(bounds.left),
        bounds.bottom.saturating_sub(bounds.top),
    )?;
    let dib = Dib::new(width, height)?;
    operation.check()?;

    // SAFETY: PrintWindow renders only this HWND into the owned top-down 32-bit DIB. Completion
    // is synchronous, and GdiFlush orders drawing before inspecting the memory.
    unsafe {
        let bytes = width * height * 4;
        dib.data.as_ptr().write_bytes(0, bytes);
        if !PrintWindow(hwnd, dib.dc, PRINT_WINDOW_FLAGS(2)).as_bool() || !GdiFlush().as_bool() {
            return Err(unavailable("Windows did not render the selected window"));
        }
        operation.check()?;
        let mut current = RECT::default();
        if GetWindowRect(hwnd, &mut current).is_err() || current != bounds {
            return Err(unavailable("Window geometry changed during capture"));
        }
        Ok(Pixels {
            bgra: std::slice::from_raw_parts(dib.data.as_ptr(), bytes).to_vec(),
            width,
            height,
        })
    }
}
