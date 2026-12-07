use super::clipboard_image::{MAX_IMAGE_BYTES, bitmap_file};
use std::{cell::Cell, os::windows::ffi::OsStringExt, path::PathBuf, rc::Rc};
use windows::{
    Win32::{
        Foundation::{HWND, POINTL, S_OK},
        System::{
            Com::{IDataObject, TYMED_HGLOBAL},
            DataExchange::{
                GetClipboardSequenceNumber, IsClipboardFormatAvailable, RegisterClipboardFormatW,
            },
            Ole::*,
            SystemServices::MODIFIERKEYS_FLAGS,
        },
        UI::Shell::{DragQueryFileW, HDROP},
    },
    core::{Ref, Result, implement, w},
};

#[path = "../selection/promised_drop.rs"]
mod promised_drop;

#[path = "../selection/promised_drop/medium.rs"]
mod medium;

use medium::{Medium, format_etc};
use promised_drop::{Formats, ImportedPaths, queue};

const MAX_FILES: u32 = 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ImageFormat {
    Png,
    Bitmap,
}

#[derive(Debug)]
pub enum DropContent {
    Paths(ImportedPaths),
    Image { bytes: Vec<u8>, format: ImageFormat },
}

#[derive(Debug)]
pub enum DropEvent {
    Over {
        document: u64,
        drag: u64,
        files: u32,
        attachable: u32,
    },
    Leave {
        document: u64,
        drag: u64,
    },
    VirtualPreparing {
        document: u64,
        drag: u64,
        active: bool,
    },
    Drop {
        document: u64,
        drag: u64,
        content: DropContent,
    },
    Paste {
        document: u64,
        content: DropContent,
    },
}

#[derive(Debug)]
pub struct DropRegistration {
    hwnd: HWND,
}

impl DropRegistration {
    pub fn attach(
        hwnd: HWND,
        notify: Rc<dyn Fn(DropEvent)>,
        document: Rc<dyn Fn() -> Option<u64>>,
    ) -> Result<Self> {
        // SAFETY: RegisterClipboardFormatW receives a static UTF-16 string.
        let png = unsafe { RegisterClipboardFormatW(w!("PNG")) } as u16;
        let virtual_drop = queue::Queue::open(notify.clone(), document.clone());
        let target: IDropTarget = DropTarget {
            notify,
            document,
            allowed: Cell::new(None),
            serial: Cell::new(0),
            png,
            virtual_drop,
            promised: Formats::register(),
        }
        .into();
        // SAFETY: OLE is initialized on the UI STA, hwnd is live and OLE retains the interface.
        unsafe { RegisterDragDrop(hwnd, &target)? };
        Ok(Self { hwnd })
    }
}

impl Drop for DropRegistration {
    fn drop(&mut self) {
        // SAFETY: Release the target on the registering apartment before the HWND is destroyed.
        let _ = unsafe { RevokeDragDrop(self.hwnd) };
    }
}

#[implement(IDropTarget)]
struct DropTarget {
    notify: Rc<dyn Fn(DropEvent)>,
    document: Rc<dyn Fn() -> Option<u64>>,
    allowed: Cell<Option<(u64, u64)>>,
    serial: Cell<u64>,
    png: u16,
    virtual_drop: Option<Rc<queue::Queue>>,
    promised: Formats,
}

impl IDropTarget_Impl for DropTarget_Impl {
    fn DragEnter(
        &self,
        data: Ref<IDataObject>,
        _: MODIFIERKEYS_FLAGS,
        _: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> Result<()> {
        let document = (self.document)();
        let virtual_offer = data
            .as_ref()
            .is_some_and(|data| self.promised.offered(data));
        let (count, attachable) = if virtual_offer {
            (0, 0)
        } else {
            data.as_ref()
                .map(|data| drop_count(data, self.png))
                .unwrap_or_default()
        };
        let can_prepare = virtual_offer
            && self
                .virtual_drop
                .as_ref()
                .is_some_and(|queue| !queue.busy());
        let allowed = copy_effect(
            effect,
            document.is_some() && document == (self.document)() && (count > 0 || can_prepare),
        );
        self.allowed.set(None);
        if let Some(document) = document.filter(|_| allowed) {
            let drag = self.serial.get().wrapping_add(1);
            self.serial.set(drag);
            self.allowed.set(Some((document, drag)));
            (self.notify)(DropEvent::Over {
                document,
                drag,
                files: count,
                attachable,
            });
        }
        Ok(())
    }

    fn DragOver(&self, _: MODIFIERKEYS_FLAGS, _: &POINTL, effect: *mut DROPEFFECT) -> Result<()> {
        let current = self
            .allowed
            .get()
            .is_some_and(|(document, _)| (self.document)() == Some(document));
        copy_effect(effect, current);
        Ok(())
    }

    fn DragLeave(&self) -> Result<()> {
        if let Some((document, drag)) = self.allowed.take() {
            (self.notify)(DropEvent::Leave { document, drag });
        }
        Ok(())
    }

    fn Drop(
        &self,
        data: Ref<IDataObject>,
        _: MODIFIERKEYS_FLAGS,
        _: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> Result<()> {
        let Some((document, drag)) = self.allowed.take() else {
            copy_effect(effect, false);
            return Ok(());
        };
        if !copy_effect(effect, (self.document)() == Some(document)) {
            (self.notify)(DropEvent::Leave { document, drag });
            return Ok(());
        }
        let data = data.as_ref();
        if let Some(data) = data
            && self.promised.offered(data)
        {
            if !self
                .virtual_drop
                .as_ref()
                .is_some_and(|queue| queue.start(data, self.promised, document, drag))
            {
                copy_effect(effect, false);
                (self.notify)(DropEvent::Leave { document, drag });
            }
            return Ok(());
        }
        if let Some(content) = data.and_then(|data| read_data(data, self.png))
            && (self.document)() == Some(document)
        {
            (self.notify)(DropEvent::Drop {
                document,
                drag,
                content,
            });
        } else {
            copy_effect(effect, false);
            (self.notify)(DropEvent::Leave { document, drag });
        }
        Ok(())
    }
}

pub fn clipboard_file_sequence() -> Option<usize> {
    // SAFETY: All queries read clipboard formats without acquiring OLE data or pumping messages.
    unsafe {
        let png = RegisterClipboardFormatW(w!("PNG"));
        let has_file = [u32::from(CF_HDROP.0), u32::from(CF_DIB.0), png]
            .into_iter()
            .any(|format| format != 0 && IsClipboardFormatAvailable(format).is_ok());
        let sequence = GetClipboardSequenceNumber();
        (has_file && sequence != 0).then_some(sequence as usize)
    }
}

pub fn paste(sequence: usize) -> Option<DropContent> {
    // SAFETY: This GUI message runs on the OLE STA outside WebView's accelerator callback.
    unsafe {
        if GetClipboardSequenceNumber() as usize != sequence {
            return None;
        }
        let data = OleGetClipboard().ok()?;
        let png = RegisterClipboardFormatW(w!("PNG")) as u16;
        let content = read_data(&data, png);
        (GetClipboardSequenceNumber() as usize == sequence)
            .then_some(content)
            .flatten()
    }
}

fn copy_effect(effect: *mut DROPEFFECT, enabled: bool) -> bool {
    // SAFETY: IDropTarget passes a writable drop effect for this synchronous callback.
    let Some(effect) = (unsafe { effect.as_mut() }) else {
        return false;
    };
    let copy = enabled && effect.contains(DROPEFFECT_COPY);
    *effect = if copy {
        DROPEFFECT_COPY
    } else {
        DROPEFFECT_NONE
    };
    copy
}

fn drop_count(data: &IDataObject, png: u16) -> (u32, u32) {
    if let Some(medium) = Medium::get(data, CF_HDROP.0) {
        // SAFETY: A CF_HDROP HGLOBAL stores an HDROP valid until ReleaseStgMedium.
        let count = medium
            .global()
            .map(|handle| {
                // SAFETY: The medium keeps the HDROP alive while its file count is queried.
                unsafe { DragQueryFileW(HDROP(handle.0), u32::MAX, None) }
            })
            .unwrap_or(0);
        return (count, count.min(20));
    }
    let count = u32::from(supports(data, png) || supports(data, CF_DIB.0));
    (count, count)
}

fn supports(data: &IDataObject, format: u16) -> bool {
    // SAFETY: OLE reads the initialized FORMATETC synchronously.
    format != 0 && unsafe { data.QueryGetData(&format_etc(format, -1, TYMED_HGLOBAL)) } == S_OK
}

fn read_data(data: &IDataObject, png: u16) -> Option<DropContent> {
    if let Some(medium) = Medium::get(data, CF_HDROP.0) {
        read_paths(&medium)
    } else {
        read_image(data, png)
    }
}

fn read_paths(medium: &Medium) -> Option<DropContent> {
    let files = paths(HDROP(medium.global()?.0));
    (!files.is_empty()).then(|| DropContent::Paths(files.into()))
}

fn read_image(data: &IDataObject, png: u16) -> Option<DropContent> {
    if let Some(bytes) = Medium::get(data, png)
        .and_then(|medium| medium.with_global(MAX_IMAGE_BYTES, <[u8]>::to_vec))
        && bytes.starts_with(b"\x89PNG\r\n\x1a\n")
    {
        return Some(DropContent::Image {
            bytes,
            format: ImageFormat::Png,
        });
    }
    let dib = Medium::get(data, CF_DIB.0)?.with_global(MAX_IMAGE_BYTES, <[u8]>::to_vec)?;
    let bytes = bitmap_file(dib)?;
    Some(DropContent::Image {
        bytes,
        format: ImageFormat::Bitmap,
    })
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
                let path = PathBuf::from(std::ffi::OsString::from_wide(&path[..written]));
                path.is_absolute().then_some(path)
            })
            .collect()
    }
}
