#[cfg(windows)]
mod medium;
mod promised_drop;

#[cfg(windows)]
use {
    super::clipboard_image::{MAX_IMAGE_BYTES, bitmap_file},
    medium::{Medium, format_etc},
    promised_drop::{Formats, ImportedPaths, queue},
    std::{cell::Cell, os::windows::ffi::OsStringExt, path::PathBuf, rc::Rc},
    windows::{
        Win32::{
            Foundation::{HWND, POINTL, S_OK},
            System::{
                Com::{IDataObject, TYMED_HGLOBAL},
                DataExchange::{
                    GetClipboardSequenceNumber, IsClipboardFormatAvailable,
                    RegisterClipboardFormatW,
                },
                Ole::*,
                SystemServices::MODIFIERKEYS_FLAGS,
            },
            UI::Shell::{DragQueryFileW, HDROP},
        },
        core::{Interface, Ref, Result, implement, w},
    },
};

#[cfg(windows)]
const MAX_FILES: u32 = 1024;

#[cfg(windows)]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ImageFormat {
    Png,
    Bitmap,
}

#[cfg(windows)]
#[derive(Debug)]
pub enum DropContent {
    Paths(ImportedPaths),
    Image { bytes: Vec<u8>, format: ImageFormat },
}

#[cfg(windows)]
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
}

#[cfg(windows)]
#[derive(Clone, Copy, Debug)]
pub enum DropAdmission {
    Offer { document: u64, drag: u64 },
    Continue { document: u64, drag: u64 },
}

#[cfg(windows)]
pub struct DropRegistration {
    hwnd: HWND,
    queue: Rc<queue::Queue>,
    pasted: Cell<Option<(queue::Key, usize)>>,
    png: u16,
    promised: Formats,
}

#[cfg(windows)]
impl DropRegistration {
    pub fn attach(
        hwnd: HWND,
        notify: Rc<dyn Fn(DropEvent)>,
        document: Rc<dyn Fn() -> Option<u64>>,
        admit: Rc<dyn Fn(DropAdmission) -> bool>,
    ) -> Result<Self> {
        // SAFETY: RegisterClipboardFormatW receives a static UTF-16 name.
        let png = unsafe { RegisterClipboardFormatW(w!("PNG")) } as u16;
        let promised = Formats::register();
        let queue = queue::Queue::open(notify, admit)
            .ok_or_else(|| windows::core::Error::from(windows::Win32::Foundation::E_FAIL))?;
        let target: IDropTarget = DropTarget {
            document,
            source: Cell::new(None),
            queue: queue.clone(),
            png,
            promised,
        }
        .into();
        // SAFETY: The live STA HWND retains its single OLE target through registration.
        unsafe { RegisterDragDrop(hwnd, &target)? };
        Ok(Self {
            hwnd,
            queue,
            pasted: Cell::new(None),
            png,
            promised,
        })
    }

    pub fn reserve_paste(&self, document: u64, sequence: usize) -> bool {
        if let Some((old, _)) = self.pasted.take() {
            self.queue.abandon(old);
        }
        if let Some(key) = self.queue.admit(document) {
            self.pasted.set(Some((key, sequence)));
            true
        } else {
            false
        }
    }

    pub fn cancel_paste(&self, sequence: usize) {
        if let Some(key) = self.take_paste(sequence) {
            self.queue.abandon(key);
        }
    }

    pub fn paste(&self, sequence: usize) {
        if let Some(key) = self.take_paste(sequence) {
            self.queue.paste(key, sequence, self.promised, self.png);
        }
    }

    fn take_paste(&self, sequence: usize) -> Option<queue::Key> {
        self.pasted.get().filter(|entry| entry.1 == sequence)?;
        self.pasted.take().map(|entry| entry.0)
    }
}

#[cfg(windows)]
impl Drop for DropRegistration {
    fn drop(&mut self) {
        // SAFETY: Release the target on the registering apartment before the HWND is destroyed.
        let _ = unsafe { RevokeDragDrop(self.hwnd) };
        if let Some((key, _)) = self.pasted.take() {
            self.queue.abandon(key);
        }
    }
}

#[cfg(windows)]
#[implement(IDropTarget)]
struct DropTarget {
    document: Rc<dyn Fn() -> Option<u64>>,
    source: Cell<Option<(queue::Key, usize)>>,
    queue: Rc<queue::Queue>,
    png: u16,
    promised: Formats,
}

#[cfg(windows)]
impl IDropTarget_Impl for DropTarget_Impl {
    fn DragEnter(
        &self,
        data: Ref<IDataObject>,
        _: MODIFIERKEYS_FLAGS,
        _: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> Result<()> {
        if let Some((old, _)) = self.source.take() {
            self.queue.abandon(old);
        }
        // Never call a provider from the STA to discover its formats. DragOver can advertise
        // COPY once the bounded worker has reported an eligible format for this admitted offer.
        // SAFETY: OLE supplies a writable DROPEFFECT slot for this callback.
        let offered_copy =
            unsafe { effect.as_ref() }.is_some_and(|effect| effect.contains(DROPEFFECT_COPY));
        copy_effect(effect, false);
        if offered_copy
            && let Some(data) = data.as_ref()
            && let Some(document) = (self.document)()
            && let Some(key) = self.queue.admit(document)
            && self.queue.probe(key, data, self.promised, self.png)
        {
            self.source.set(Some((key, data.as_raw() as usize)));
        }
        Ok(())
    }

    fn DragOver(&self, _: MODIFIERKEYS_FLAGS, _: &POINTL, effect: *mut DROPEFFECT) -> Result<()> {
        let ready = self
            .source
            .get()
            .is_some_and(|(key, _)| self.queue.ready(key));
        copy_effect(effect, ready);
        Ok(())
    }

    fn DragLeave(&self) -> Result<()> {
        if let Some((key, _)) = self.source.take() {
            self.queue.abandon(key);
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
        if let Some((key, source)) = self.source.take() {
            let agreed = data
                .as_ref()
                .is_some_and(|data| data.as_raw() as usize == source)
                && self.queue.ready(key);
            if !copy_effect(effect, agreed) || !self.queue.drop_offer(key) {
                copy_effect(effect, false);
                self.queue.abandon(key);
            }
        } else {
            copy_effect(effect, false);
        }
        Ok(())
    }
}

#[cfg(windows)]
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

#[cfg(windows)]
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

#[cfg(windows)]
fn supports(data: &IDataObject, format: u16) -> bool {
    // SAFETY: OLE reads the initialized FORMATETC synchronously.
    format != 0 && unsafe { data.QueryGetData(&format_etc(format, -1, TYMED_HGLOBAL)) } == S_OK
}

#[cfg(windows)]
fn offered_format(data: &IDataObject, png: u16, active: impl Fn() -> bool) -> Option<u16> {
    [CF_HDROP.0, png, CF_DIB.0]
        .into_iter()
        .find(|&format| active() && supports(data, format))
}

#[cfg(windows)]
fn read_data(
    data: &IDataObject,
    format: u16,
    png: u16,
    active: impl Fn() -> bool,
) -> Option<DropContent> {
    active().then_some(())?;
    let medium = Medium::get(data, format)?;
    active().then_some(())?;
    if format == CF_HDROP.0 {
        let files = paths(HDROP(medium.global()?.0));
        return (!files.is_empty()).then(|| DropContent::Paths(files.into()));
    }
    let bytes = medium.with_global(MAX_IMAGE_BYTES, <[u8]>::to_vec)?;
    if format == png && bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some(DropContent::Image {
            bytes,
            format: ImageFormat::Png,
        })
    } else if format == CF_DIB.0 {
        Some(DropContent::Image {
            bytes: bitmap_file(bytes)?,
            format: ImageFormat::Bitmap,
        })
    } else {
        None
    }
}

#[cfg(windows)]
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
