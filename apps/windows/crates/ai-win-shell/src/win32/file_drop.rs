#[cfg(windows)]
mod medium;
mod promised_drop;
#[cfg(windows)]
mod reader;
#[cfg_attr(not(windows), allow(dead_code))]
mod routing;

#[cfg(windows)]
pub use reader::clipboard_file_sequence;

#[cfg(windows)]
use {
    medium::Medium,
    promised_drop::{Formats, ImportedPaths, queue},
    reader::{hdrop_count, offered_format, read_data, supports},
    routing::offer_counts,
    std::{cell::Cell, rc::Rc},
    windows::{
        Win32::{
            Foundation::{HWND, POINTL},
            System::{
                Com::IDataObject, DataExchange::RegisterClipboardFormatW, Ole::*,
                SystemServices::MODIFIERKEYS_FLAGS,
            },
        },
        core::{Interface, Ref, Result, implement, w},
    },
};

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
    ImageFailure { reason: &'static str },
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
