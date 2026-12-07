use super::Pin;
use crate::win32::{SystemAppearance, dpi_geometry::pixels};
use windows::{
    Win32::{
        Foundation::{COLORREF, HWND, LPARAM, LRESULT, RECT, WPARAM},
        Graphics::Gdi::*,
        UI::{
            HiDpi::GetDpiForWindow,
            Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
            WindowsAndMessaging::*,
        },
    },
    core::w,
};

const IMAGE_SUBCLASS: usize = 1;
const FOOTER_DIP: f64 = 26.0;

pub(super) fn open(parent: HWND, pin: &Pin) -> Result<HWND, String> {
    // SAFETY: This native child is retained under the pinned root; the Pin lives through
    // destruction of the HWND and its subclass.
    unsafe {
        let hwnd = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            w!("STATIC"),
            w!(""),
            WS_CHILD | WS_VISIBLE,
            0,
            0,
            1,
            1,
            Some(parent),
            None,
            None,
            None,
        )
        .map_err(|error| error.to_string())?;
        if !SetWindowSubclass(
            hwnd,
            Some(receive),
            IMAGE_SUBCLASS,
            std::ptr::from_ref(pin) as usize,
        )
        .as_bool()
        {
            let _ = DestroyWindow(hwnd);
            return Err("Windows could not show the pinned image.".into());
        }
        Ok(hwnd)
    }
}

pub(super) fn footer(hwnd: HWND) -> i32 {
    // SAFETY: This is the DPI of the owned pinned HWND.
    pixels(FOOTER_DIP, unsafe { GetDpiForWindow(hwnd) }.max(96))
}

pub(super) fn layout(hwnd: HWND, image: HWND) {
    if image.is_invalid() {
        return;
    }
    let mut area = RECT::default();
    // SAFETY: Both windows are owned by this pin, and area is a live output.
    unsafe {
        if GetClientRect(hwnd, &mut area).is_ok() {
            let _ = SetWindowPos(
                image,
                None,
                0,
                0,
                area.right.max(1),
                (area.bottom - footer(hwnd)).max(1),
                SWP_NOACTIVATE | SWP_NOZORDER,
            );
        }
        let _ = InvalidateRect(Some(hwnd), None, false);
    }
}

pub(super) fn paint_footer(hwnd: HWND, instructions: &str, appearance: &SystemAppearance) {
    let mut state = PAINTSTRUCT::default();
    // SAFETY: GDI objects stay inside this synchronous paint and are restored before release.
    unsafe {
        let dc = BeginPaint(hwnd, &mut state);
        let mut zone = RECT::default();
        if !dc.is_invalid() && GetClientRect(hwnd, &mut zone).is_ok() {
            zone.top = (zone.bottom - footer(hwnd)).max(0);
            let (background, text) = if appearance.high_contrast {
                (
                    COLORREF(GetSysColor(COLOR_WINDOW)),
                    COLORREF(GetSysColor(COLOR_WINDOWTEXT)),
                )
            } else if appearance.dark {
                (COLORREF(0x00252525), COLORREF(0x00fafafa))
            } else {
                (COLORREF(0x00f7f7f7), COLORREF(0x00212121))
            };
            let brush = CreateSolidBrush(background);
            if !brush.is_invalid() {
                FillRect(dc, &zone, brush);
                let _ = DeleteObject(brush.into());
            }
            let font = CreateFontW(
                -pixels(12.0, GetDpiForWindow(hwnd).max(96)),
                0,
                0,
                0,
                FW_NORMAL.0 as i32,
                0,
                0,
                0,
                DEFAULT_CHARSET,
                OUT_DEFAULT_PRECIS,
                CLIP_DEFAULT_PRECIS,
                CLEARTYPE_QUALITY,
                DEFAULT_PITCH.0.into(),
                w!("Segoe UI"),
            );
            let old = (!font.is_invalid()).then(|| SelectObject(dc, font.into()));
            SetBkMode(dc, TRANSPARENT);
            SetTextColor(dc, text);
            let mut words: Vec<u16> = instructions.encode_utf16().collect();
            zone.left += 6;
            zone.right -= 6;
            DrawTextW(
                dc,
                &mut words,
                &mut zone,
                DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX,
            );
            if let Some(old) = old {
                SelectObject(dc, old);
                let _ = DeleteObject(font.into());
            }
        }
        let _ = EndPaint(hwnd, &state);
    }
}

unsafe extern "system" fn receive(
    hwnd: HWND,
    message: u32,
    w: WPARAM,
    l: LPARAM,
    id: usize,
    data: usize,
) -> LRESULT {
    // SAFETY: SetWindowSubclass received the owning box's live address.
    let pin = unsafe { &*(data as *const Pin) };
    match message {
        WM_PAINT => {
            pin.canvas.borrow_mut().paint_image(hwnd, &pin.pixels);
            return LRESULT(0);
        }
        WM_ERASEBKGND => return LRESULT(1),
        WM_NCHITTEST => return LRESULT(HTTRANSPARENT as isize),
        WM_NCDESTROY => {
            // SAFETY: Remove only this subclass from its child before the box can be released.
            let _ = unsafe { RemoveWindowSubclass(hwnd, Some(receive), id) };
        }
        _ => {}
    }
    // SAFETY: Forward every unhandled message to this native child only.
    unsafe { DefSubclassProc(hwnd, message, w, l) }
}
