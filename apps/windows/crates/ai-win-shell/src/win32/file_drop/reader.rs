use super::{
    DropContent, ImageFormat,
    medium::{Medium, format_etc},
    routing::{AvailableFormats, ClipboardOffer, select_clipboard_offer},
};
use crate::win32::clipboard_image::{
    BitmapError, MAX_DIB_BYTES, MAX_IMAGE_BYTES, decode_bitmap_file,
};
use std::{os::windows::ffi::OsStringExt, path::PathBuf};
use windows::{
    Win32::{
        Foundation::S_OK,
        System::{
            Com::{IDataObject, TYMED_HGLOBAL},
            DataExchange::{
                GetClipboardSequenceNumber, IsClipboardFormatAvailable, RegisterClipboardFormatW,
            },
            Ole::{CF_DIB, CF_HDROP, CF_TEXT, CF_UNICODETEXT},
        },
        UI::Shell::{DragQueryFileW, HDROP},
    },
    core::w,
};

const MAX_FILES: u32 = 1024;

pub fn clipboard_file_sequence() -> Option<usize> {
    // SAFETY: All queries read clipboard formats without acquiring OLE data or pumping messages.
    unsafe {
        let has = |format: u32| format != 0 && IsClipboardFormatAvailable(format).is_ok();
        let png = RegisterClipboardFormatW(w!("PNG"));
        let offer = select_clipboard_offer(AvailableFormats {
            files: has(u32::from(CF_HDROP.0)),
            text: has(u32::from(CF_UNICODETEXT.0)) || has(u32::from(CF_TEXT.0)),
            png: has(png),
            dib: has(u32::from(CF_DIB.0)),
        });
        let sequence = GetClipboardSequenceNumber();
        (offer.is_some() && sequence != 0).then_some(sequence as usize)
    }
}

pub(super) fn supports(data: &IDataObject, format: u16) -> bool {
    // SAFETY: OLE reads the initialized FORMATETC synchronously.
    format != 0 && unsafe { data.QueryGetData(&format_etc(format, -1, TYMED_HGLOBAL)) } == S_OK
}

pub(super) fn offered_format(
    data: &IDataObject,
    png: u16,
    active: impl Fn() -> bool,
) -> Option<u16> {
    let has = |format: u16| active() && supports(data, format);
    if has(CF_HDROP.0) {
        return active().then_some(CF_HDROP.0);
    }
    let text = has(CF_UNICODETEXT.0) || has(CF_TEXT.0);
    if !active() {
        return None;
    }
    let has_png = !text && has(png);
    let has_dib = !text && !has_png && has(CF_DIB.0);
    let offer = select_clipboard_offer(AvailableFormats {
        files: false,
        text,
        png: has_png,
        dib: has_dib,
    })?;
    active().then_some(match offer {
        ClipboardOffer::Files => CF_HDROP.0,
        ClipboardOffer::Png => png,
        ClipboardOffer::Dib => CF_DIB.0,
    })
}

pub(super) fn hdrop_count(data: &IDataObject, active: impl Fn() -> bool) -> u32 {
    if !active() {
        return 0;
    }
    let Some(medium) = Medium::get(data, CF_HDROP.0) else {
        return 1;
    };
    let Some(global) = medium.global() else {
        return 1;
    };
    // SAFETY: The medium keeps the HDROP alive for this synchronous item-count query.
    unsafe { DragQueryFileW(HDROP(global.0), u32::MAX, None) }.max(1)
}

pub(super) fn read_data(
    data: &IDataObject,
    format: u16,
    png: u16,
    active: impl Fn() -> bool,
) -> Option<DropContent> {
    active().then_some(())?;
    if format == CF_HDROP.0 {
        let medium = Medium::get(data, format)?;
        active().then_some(())?;
        let files = paths(HDROP(medium.global()?.0));
        return (!files.is_empty()).then(|| DropContent::Paths(files.into()));
    }
    let Some(medium) = Medium::get(data, format) else {
        return active().then_some(DropContent::ImageFailure {
            reason: "unreadable",
        });
    };
    active().then_some(())?;
    let Some(size) = medium.global_size() else {
        return Some(DropContent::ImageFailure {
            reason: "unreadable",
        });
    };
    if format == png {
        return Some(read_png(&medium, size));
    }
    if format == CF_DIB.0 {
        return Some(read_dib(&medium, size));
    }
    None
}

fn read_png(medium: &Medium, size: usize) -> DropContent {
    if size > MAX_IMAGE_BYTES {
        return DropContent::ImageFailure { reason: "tooLarge" };
    }
    let Some(bytes) = medium.with_global(MAX_IMAGE_BYTES, <[u8]>::to_vec) else {
        return DropContent::ImageFailure {
            reason: "unreadable",
        };
    };
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        DropContent::Image {
            bytes,
            format: ImageFormat::Png,
        }
    } else {
        DropContent::ImageFailure {
            reason: "unsupported",
        }
    }
}

fn read_dib(medium: &Medium, size: usize) -> DropContent {
    if size > MAX_DIB_BYTES {
        return DropContent::ImageFailure { reason: "tooLarge" };
    }
    let Some(bytes) = medium.with_global(MAX_DIB_BYTES, <[u8]>::to_vec) else {
        return DropContent::ImageFailure {
            reason: "unreadable",
        };
    };
    match decode_bitmap_file(bytes) {
        Ok(bytes) => DropContent::Image {
            bytes,
            format: ImageFormat::Bitmap,
        },
        Err(BitmapError::TooLarge) => DropContent::ImageFailure { reason: "tooLarge" },
        Err(BitmapError::Malformed) => DropContent::ImageFailure {
            reason: "unsupported",
        },
    }
}

fn paths(drop: HDROP) -> Vec<PathBuf> {
    // SAFETY: The caller keeps the medium that owns HDROP alive for the whole iteration.
    unsafe {
        let count = DragQueryFileW(drop, u32::MAX, None).min(MAX_FILES);
        (0..count)
            .filter_map(|index| {
                let chars = DragQueryFileW(drop, index, None);
                if chars == 0 || chars > 32_767 {
                    return None;
                }
                let mut path = vec![0u16; chars as usize + 1];
                let written = DragQueryFileW(drop, index, Some(&mut path)) as usize;
                let path = PathBuf::from(std::ffi::OsString::from_wide(path.get(..written)?));
                path.is_absolute().then_some(path)
            })
            .collect()
    }
}
