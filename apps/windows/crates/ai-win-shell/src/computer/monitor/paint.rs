use super::{
    Live,
    board::{Preview, PreviewStatus, Tile},
    desktop,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{
    sync::atomic::{AtomicU64, Ordering},
    time::Instant,
};
use windows::{
    Win32::{
        Foundation::*,
        Graphics::{Gdi::*, Imaging::*},
        System::Com::*,
        UI::{Shell::SHCreateMemStream, WindowsAndMessaging::GetClientRect},
    },
    core::Result,
};

fn image(data: &str) -> Result<(i32, i32, Vec<u8>)> {
    let bytes = STANDARD.decode(data).map_err(|_| E_INVALIDARG)?;
    // SAFETY: the board admitted bounded JPEG bytes; the WIC decoder holds a live stream.
    unsafe {
        let f: IWICImagingFactory =
            CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
        let stream = SHCreateMemStream(Some(&bytes)).ok_or(E_FAIL)?;
        let decoder =
            f.CreateDecoderFromStream(&stream, std::ptr::null(), WICDecodeMetadataCacheOnLoad)?;
        if decoder.GetContainerFormat()? != GUID_ContainerFormatJpeg {
            return Err(E_INVALIDARG.into());
        }
        let bitmap = decoder.GetFrame(0)?;
        let (mut w, mut h) = (0, 0);
        bitmap.GetSize(&mut w, &mut h)?;
        if w == 0 || h == 0 || w.max(h) > 1280 {
            return Err(E_INVALIDARG.into());
        }
        let convert = f.CreateFormatConverter()?;
        convert.Initialize(
            &bitmap,
            &GUID_WICPixelFormat32bppBGRA,
            WICBitmapDitherTypeNone,
            None,
            0.,
            WICBitmapPaletteTypeCustom,
        )?;
        let mut buf = vec![0; (w * h * 4) as usize];
        convert.CopyPixels(std::ptr::null(), w * 4, &mut buf)?;
        Ok((w as i32, h as i32, buf))
    }
}

pub(super) fn draw(hwnd: HWND, board: &Live, serial: &AtomicU64) {
    // SAFETY: this WM_PAINT owns the paired DC, and the brushes/font are shared system objects.
    unsafe {
        let mut ps = PAINTSTRUCT::default();
        let dc = BeginPaint(hwnd, &mut ps);
        let mut bounds = RECT::default();
        let _ = GetClientRect(hwnd, &mut bounds);
        FillRect(dc, &bounds, GetSysColorBrush(COLOR_WINDOW));
        SetBkMode(dc, TRANSPARENT);
        SetTextColor(dc, COLORREF(GetSysColor(COLOR_WINDOWTEXT)));
        let font = SelectObject(dc, GetStockObject(DEFAULT_GUI_FONT));
        let stamp = serial.load(Ordering::Acquire);
        let locked = !desktop::interactive();
        if let Ok(b) = board.try_lock() {
            let (revision, tiles) = b.snapshot(stamp, locked, Instant::now());
            drop(b);
            draw_tiles(dc, bounds, &tiles, |expires| {
                Instant::now() < expires
                    && desktop::interactive()
                    && serial.load(Ordering::Acquire) == stamp
                    && board
                        .try_lock()
                        .is_ok_and(|b| b.accepts_pixels(revision, stamp))
            });
        }
        if !font.is_invalid() {
            SelectObject(dc, font);
        }
        let _ = EndPaint(hwnd, &ps);
    }
}

fn draw_tiles(dc: HDC, bounds: RECT, tiles: &[Tile], admits: impl Fn(Instant) -> bool) {
    if tiles.is_empty() {
        return;
    }
    text(
        dc,
        "Close this window or press Esc to stop computer use.",
        RECT {
            left: 16,
            top: 10,
            right: (bounds.right - 16).max(16),
            bottom: 42,
        },
        DT_LEFT | DT_SINGLELINE | DT_END_ELLIPSIS,
    );
    let cols: i32 = if tiles.len() > 1 { 2 } else { 1 };
    let rows = tiles.len().div_ceil(cols as usize) as i32;
    let h = (bounds.bottom - 48).max(0) / rows;
    let w = (bounds.right - 16).max(0) / cols;
    if h <= 36 || w <= 12 {
        return;
    }
    for (i, tile) in tiles.iter().enumerate() {
        let x = 8 + i as i32 % cols * w;
        let y = 44 + i as i32 / cols * h;
        let area = RECT {
            left: x + 6,
            top: y + 6,
            right: x + w - 6,
            bottom: y + h - 30,
        };
        // SAFETY: shared COLOR_BTNFACE brush. Each tile is erased before decoding the current frame.
        unsafe { FillRect(dc, &area, GetSysColorBrush(COLOR_BTNFACE)) };
        match &tile.preview {
            Preview::Status(reason) => status(dc, area, *reason),
            Preview::Image {
                jpeg,
                expires,
                guard,
            } => {
                if let Ok(img) = image(jpeg)
                    && admits(*expires)
                    && guard.as_ref().is_none_or(|valid| valid())
                {
                    if !stretch(dc, area, img) {
                        status(dc, area, PreviewStatus::Paused);
                    }
                } else {
                    status(dc, area, PreviewStatus::Paused);
                }
            }
        }
        text(
            dc,
            &tile.label,
            RECT {
                left: area.left,
                top: area.bottom + 3,
                right: area.right,
                bottom: y + h,
            },
            DT_SINGLELINE | DT_END_ELLIPSIS,
        );
    }
}

fn status(dc: HDC, area: RECT, reason: PreviewStatus) {
    let text_flags = DT_SINGLELINE | DT_CENTER | DT_VCENTER | DT_END_ELLIPSIS;
    let height = area.bottom - area.top;
    let detail = reason.detail().filter(|_| height >= 52);
    let center = area.top + height / 2;
    if let Some(detail) = detail {
        text(
            dc,
            reason.title(),
            RECT {
                bottom: center,
                ..area
            },
            (text_flags & !DT_VCENTER) | DT_BOTTOM,
        );
        text(
            dc,
            detail,
            RECT {
                top: center + 2,
                bottom: center + 26,
                ..area
            },
            text_flags,
        );
    } else {
        text(dc, reason.title(), area, text_flags);
    }
}

fn text(dc: HDC, content: &str, mut area: RECT, flags: DRAW_TEXT_FORMAT) {
    if area.bottom <= area.top || area.right <= area.left {
        return;
    }
    let mut units = content.encode_utf16().collect::<Vec<_>>();
    // SAFETY: DrawTextW receives the caller's live DC, a bounded slice, and a writable RECT.
    unsafe { DrawTextW(dc, &mut units, &mut area, flags | DT_NOPREFIX) };
}

fn stretch(dc: HDC, area: RECT, (iw, ih, buf): (i32, i32, Vec<u8>)) -> bool {
    let scale = (f64::from(area.right - area.left) / f64::from(iw))
        .min(f64::from(area.bottom - area.top) / f64::from(ih));
    let dw = (f64::from(iw) * scale) as i32;
    let dh = (f64::from(ih) * scale) as i32;
    if dw == 0 || dh == 0 {
        return false;
    }
    let bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: iw,
            biHeight: -ih,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    // SAFETY: image() allocated exactly iw * ih packed BGRA pixels for the bounded WIC JPEG.
    unsafe {
        StretchDIBits(
            dc,
            area.left + (area.right - area.left - dw) / 2,
            area.top + (area.bottom - area.top - dh) / 2,
            dw,
            dh,
            0,
            0,
            iw,
            ih,
            Some(buf.as_ptr().cast()),
            &bmi,
            DIB_RGB_COLORS,
            SRCCOPY,
        ) > 0
    }
}
