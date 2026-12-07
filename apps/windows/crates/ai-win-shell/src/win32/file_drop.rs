use super::clipboard_image::{MAX_IMAGE_BYTES, bitmap_file};
use std::{cell::Cell, os::windows::ffi::OsStringExt, path::PathBuf, rc::Rc};
use windows::{
    Win32::{
        Foundation::{HGLOBAL, HWND, POINTL},
        System::{
            Com::{DVASPECT_CONTENT, FORMATETC, IDataObject, STGMEDIUM, TYMED_HGLOBAL},
            DataExchange::{
                GetClipboardSequenceNumber, IsClipboardFormatAvailable, RegisterClipboardFormatW,
            },
            Memory::{GlobalLock, GlobalSize, GlobalUnlock},
            Ole::*,
            SystemServices::MODIFIERKEYS_FLAGS,
        },
        UI::Shell::{DragQueryFileW, HDROP},
    },
    core::{Ref, Result, implement, w},
};

const MAX_FILES: u32 = 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ImageFormat {
    Png,
    Bitmap,
}

#[derive(Debug)]
pub enum DropContent {
    Paths(Vec<PathBuf>),
    Image { bytes: Vec<u8>, format: ImageFormat },
}

#[derive(Debug)]
pub enum DropEvent {
    Over { files: u32, attachable: u32 },
    Leave,
    Drop(DropContent),
}

#[derive(Debug)]
pub struct DropRegistration(HWND);

impl DropRegistration {
    pub fn attach(hwnd: HWND, notify: Rc<dyn Fn(DropEvent)>) -> Result<Self> {
        // SAFETY: RegisterClipboardFormatW receives a static UTF-16 string.
        let png = unsafe { RegisterClipboardFormatW(w!("PNG")) } as u16;
        let target: IDropTarget = DropTarget {
            notify,
            allowed: Cell::new(false),
            png,
        }
        .into();
        // SAFETY: OLE is initialized on the UI STA, hwnd is live and OLE retains the interface.
        unsafe { RegisterDragDrop(hwnd, &target)? };
        Ok(Self(hwnd))
    }
}

impl Drop for DropRegistration {
    fn drop(&mut self) {
        // SAFETY: Release the target on the registering apartment before the HWND is destroyed.
        let _ = unsafe { RevokeDragDrop(self.0) };
    }
}

#[implement(IDropTarget)]
struct DropTarget {
    notify: Rc<dyn Fn(DropEvent)>,
    allowed: Cell<bool>,
    png: u16,
}

impl IDropTarget_Impl for DropTarget_Impl {
    fn DragEnter(
        &self,
        data: Ref<IDataObject>,
        _: MODIFIERKEYS_FLAGS,
        _: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> Result<()> {
        let count = data
            .as_ref()
            .map(|data| drop_count(data, self.png))
            .unwrap_or(0);
        let allowed = copy_effect(effect, count > 0);
        self.allowed.set(allowed);
        if allowed {
            (self.notify)(DropEvent::Over {
                files: count,
                attachable: count.min(20),
            });
        }
        Ok(())
    }

    fn DragOver(&self, _: MODIFIERKEYS_FLAGS, _: &POINTL, effect: *mut DROPEFFECT) -> Result<()> {
        copy_effect(effect, self.allowed.get());
        Ok(())
    }

    fn DragLeave(&self) -> Result<()> {
        if self.allowed.replace(false) {
            (self.notify)(DropEvent::Leave);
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
        let permitted = copy_effect(effect, self.allowed.replace(false));
        let content = permitted
            .then(|| read_data(data.as_ref()?, self.png))
            .flatten();
        if let Some(content) = content {
            (self.notify)(DropEvent::Drop(content));
        } else {
            copy_effect(effect, false);
            (self.notify)(DropEvent::Leave);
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

fn drop_count(data: &IDataObject, png: u16) -> u32 {
    if let Some(medium) = Medium::get(data, CF_HDROP.0) {
        // SAFETY: A CF_HDROP HGLOBAL stores an HDROP valid until ReleaseStgMedium.
        return medium
            .global()
            .map(|handle| {
                // SAFETY: The medium keeps the HDROP alive while its file count is queried.
                unsafe { DragQueryFileW(HDROP(handle.0), u32::MAX, None) }
            })
            .unwrap_or(0);
    }
    u32::from(supports(data, png) || supports(data, CF_DIB.0))
}

fn supports(data: &IDataObject, format: u16) -> bool {
    // SAFETY: OLE reads the initialized FORMATETC synchronously.
    format != 0 && unsafe { data.QueryGetData(&format_etc(format)) }.is_ok()
}

fn read_data(data: &IDataObject, png: u16) -> Option<DropContent> {
    if let Some(medium) = Medium::get(data, CF_HDROP.0) {
        let files = paths(HDROP(medium.global()?.0));
        return (!files.is_empty()).then_some(DropContent::Paths(files));
    }
    if let Some(bytes) = Medium::get(data, png).and_then(|medium| medium.bytes())
        && bytes.starts_with(b"\x89PNG\r\n\x1a\n")
    {
        return Some(DropContent::Image {
            bytes,
            format: ImageFormat::Png,
        });
    }
    let bytes = bitmap_file(Medium::get(data, CF_DIB.0)?.bytes()?)?;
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

struct Medium(STGMEDIUM);

impl Medium {
    fn get(data: &IDataObject, format: u16) -> Option<Self> {
        if format == 0 {
            return None;
        }
        // SAFETY: OLE reads the initialized format and transfers a releaseable medium on success.
        unsafe { data.GetData(&format_etc(format)) }.ok().map(Self)
    }

    fn global(&self) -> Option<HGLOBAL> {
        if self.0.tymed != TYMED_HGLOBAL.0 as u32 {
            return None;
        }
        // SAFETY: The union member matches the checked discriminant.
        let global = unsafe { self.0.u.hGlobal };
        (!global.is_invalid()).then_some(global)
    }

    fn bytes(&self) -> Option<Vec<u8>> {
        let global = self.global()?;
        // SAFETY: GlobalLock leases the provider-owned buffer until GlobalUnlock. GlobalSize
        // bounds the copy; neither buffer nor handles escape the medium.
        unsafe {
            let size = GlobalSize(global);
            if size == 0 || size > MAX_IMAGE_BYTES {
                return None;
            }
            let memory = GlobalLock(global);
            if memory.is_null() {
                return None;
            }
            let bytes = std::slice::from_raw_parts(memory.cast::<u8>(), size).to_vec();
            let _ = GlobalUnlock(global);
            Some(bytes)
        }
    }
}

impl Drop for Medium {
    fn drop(&mut self) {
        // SAFETY: This value owns the storage medium returned by OLE and releases it exactly once.
        unsafe { ReleaseStgMedium(&mut self.0) };
    }
}

fn format_etc(format: u16) -> FORMATETC {
    FORMATETC {
        cfFormat: format,
        ptd: std::ptr::null_mut(),
        dwAspect: DVASPECT_CONTENT.0,
        lindex: -1,
        tymed: TYMED_HGLOBAL.0 as u32,
    }
}
