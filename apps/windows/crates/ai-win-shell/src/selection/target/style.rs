use super::{Failure, style_read::read_style};
use windows::Win32::{
    Foundation::{ERROR_SUCCESS, GetLastError, HWND, SetLastError},
    UI::WindowsAndMessaging::{GWL_STYLE, GetWindowLongPtrW},
};

pub(in crate::capabilities::surfaces::selection) fn window_style(
    window: HWND,
) -> Result<i32, Failure> {
    // SAFETY: Read only GWL_STYLE from an opaque HWND. Zero is a valid result if last error
    // remains clear. An unknown style must never be treated as a writable or non-password field.
    unsafe {
        read_style(
            || SetLastError(ERROR_SUCCESS),
            || GetWindowLongPtrW(window, GWL_STYLE),
            || GetLastError() != ERROR_SUCCESS,
        )
    }
}
