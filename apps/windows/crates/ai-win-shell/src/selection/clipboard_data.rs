use std::mem::size_of_val;
use windows::{
    Win32::{
        Foundation::{
            ERROR_SUCCESS, GetLastError, GlobalFree, HANDLE, HGLOBAL, HWND, SetLastError,
        },
        System::{
            DataExchange::*,
            Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock},
        },
    },
    core::w,
};

pub(super) const UNICODE: u32 = 13;
const MAX_SNAPSHOT_BYTES: usize = 32 * 1024 * 1024;
const MAX_FORMATS: usize = 24;

pub(super) struct Clipboard;

impl Clipboard {
    pub fn open(owner: HWND) -> Option<Self> {
        // SAFETY: The caller's private clipboard HWND remains alive through the guard.
        unsafe { OpenClipboard(Some(owner)) }.ok()?;
        Some(Self)
    }

    pub fn snapshot(&self, active: &impl Fn() -> bool, privacy: &Privacy) -> Option<Vec<Entry>> {
        let mut entries = Vec::new();
        let mut previous = 0;
        let mut remaining = MAX_SNAPSHOT_BYTES;
        loop {
            if !active() {
                return None;
            }
            // SAFETY: Enumerating an open clipboard does not change ownership or its data.
            let format = unsafe {
                SetLastError(ERROR_SUCCESS);
                let next = EnumClipboardFormats(previous);
                if next == 0 {
                    return (GetLastError() == ERROR_SUCCESS).then_some(entries);
                }
                next
            };
            if entries.len() >= MAX_FORMATS || !privacy.can_duplicate(format) {
                return None;
            }
            // SAFETY: Only enumerated HGLOBAL formats reach here. The data stays owned by the
            // clipboard while locked. Unknown provider/private formats cause refusal above.
            let source = HGLOBAL(unsafe { GetClipboardData(format) }.ok()?.0);
            let (memory, bytes) = Memory::duplicate(source, remaining)?;
            remaining -= bytes;
            entries.push(Entry { format, memory });
            previous = format;
        }
    }

    pub fn clear(&self) -> bool {
        // SAFETY: The calling thread holds the open clipboard guard.
        unsafe { EmptyClipboard() }.is_ok()
    }

    pub fn offer_unicode(&self) -> bool {
        // SAFETY: NULL requests delayed rendering on the private clipboard owner HWND. A null
        // handle is normal for a successful offer, so confirm the newly offered format instead.
        unsafe {
            let _ = SetClipboardData(UNICODE, None);
            IsClipboardFormatAvailable(UNICODE).is_ok()
        }
    }
}

impl Clipboard {
    pub(super) fn copy_text(&self, privacy: &Privacy, limit: usize) -> Option<String> {
        // SAFETY: OpenClipboard is held by this exact-source transaction. A file drop is never a
        // text selection. HTML is examined only to reject a table and is never returned.
        if unsafe { IsClipboardFormatAvailable(15) }.is_ok() {
            return None;
        }
        // SAFETY: Checking the registered HTML clipboard format reads availability only.
        let has_html = unsafe { IsClipboardFormatAvailable(privacy.html) }.is_ok();
        if privacy.html != 0 && has_html {
            let table = Self::read(privacy.html, 1024 * 1024, |bytes| {
                bytes
                    .windows(6)
                    .any(|tag| tag.eq_ignore_ascii_case(b"<table"))
            })?;
            if table {
                return None;
            }
        }
        Self::read(UNICODE, (limit + 1) * 2, |bytes| {
            let units: Vec<_> = bytes
                .as_chunks::<2>()
                .0
                .iter()
                .map(|unit| u16::from_le_bytes(*unit))
                .take_while(|unit| *unit != 0)
                .collect();
            if units.len() * 2 == bytes.len() || units.len() > limit {
                return None;
            }
            let text = String::from_utf16(&units).ok()?;
            (!text.trim().is_empty()).then_some(text)
        })?
    }

    fn read<T>(format: u32, limit: usize, f: impl FnOnce(&[u8]) -> T) -> Option<T> {
        // SAFETY: The open clipboard retains the HGLOBAL for the known formats passed here.
        unsafe {
            let handle = HGLOBAL(GetClipboardData(format).ok()?.0);
            let bytes = GlobalSize(handle);
            if bytes == 0 || bytes > limit {
                return None;
            }
            let address = GlobalLock(handle).cast::<u8>();
            if address.is_null() {
                return None;
            }
            let result = f(std::slice::from_raw_parts(address, bytes));
            let _ = GlobalUnlock(handle);
            Some(result)
        }
    }
}

impl Drop for Clipboard {
    fn drop(&mut self) {
        // SAFETY: Only successful OpenClipboard creates this guard on the same thread.
        let _ = unsafe { CloseClipboard() };
    }
}

pub(super) struct Privacy {
    history: u32,
    monitor: u32,
    cloud: u32,
    html: u32,
    rtf: u32,
    png: u32,
}

impl Privacy {
    pub fn register() -> Option<Self> {
        // SAFETY: Windows reads the fixed, terminated format names synchronously.
        let ids = unsafe {
            Self {
                history: RegisterClipboardFormatW(w!("CanIncludeInClipboardHistory")),
                monitor: RegisterClipboardFormatW(w!(
                    "ExcludeClipboardContentFromMonitorProcessing"
                )),
                cloud: RegisterClipboardFormatW(w!("CanUploadToCloudClipboard")),
                html: RegisterClipboardFormatW(w!("HTML Format")),
                rtf: RegisterClipboardFormatW(w!("Rich Text Format")),
                png: RegisterClipboardFormatW(w!("PNG")),
            }
        };
        (ids.history != 0 && ids.monitor != 0 && ids.cloud != 0).then_some(ids)
    }

    fn can_duplicate(&self, format: u32) -> bool {
        // CF_TEXT, CF_OEMTEXT, CF_DIB, CF_UNICODETEXT, CF_HDROP, CF_LOCALE, CF_DIBV5 store HGLOBALs.
        matches!(format, 1 | 7 | 8 | 13 | 15 | 16 | 17)
            || [
                self.history,
                self.monitor,
                self.cloud,
                self.html,
                self.rtf,
                self.png,
            ]
            .contains(&format)
    }

    pub(super) fn marker(&self, entry: &Entry) -> bool {
        [self.history, self.cloud, self.monitor].contains(&entry.format)
    }

    pub fn entries(&self) -> Option<[Entry; 3]> {
        Some([
            Entry {
                format: self.history,
                memory: Memory::from_bytes(&[0; 4])?,
            },
            Entry {
                format: self.monitor,
                memory: Memory::from_bytes(&[0; 4])?,
            },
            Entry {
                format: self.cloud,
                memory: Memory::from_bytes(&[0; 4])?,
            },
        ])
    }
}

pub(super) struct Entry {
    format: u32,
    memory: Memory,
}

impl Entry {
    pub fn unicode(text: &str) -> Option<Self> {
        let units: Vec<u16> = text.encode_utf16().chain([0]).collect();
        // SAFETY: This is a live UTF-16 array, read only to initialize a Win32 Unicode buffer.
        let bytes = unsafe {
            std::slice::from_raw_parts(units.as_ptr().cast(), size_of_val(units.as_slice()))
        };
        Some(Self {
            format: UNICODE,
            memory: Memory::from_bytes(bytes)?,
        })
    }

    /// Only with an open clipboard this thread owns, or its active WM_RENDERFORMAT callback.
    pub fn set(self) -> bool {
        // SAFETY: This entry owns its HGLOBAL, which passes to Windows only upon success.
        let result = unsafe { SetClipboardData(self.format, Some(HANDLE(self.memory.0.0))) };
        if result.is_err() {
            return false;
        }
        std::mem::forget(self.memory);
        true
    }
}

struct Memory(HGLOBAL);

impl Memory {
    fn from_bytes(bytes: &[u8]) -> Option<Self> {
        // SAFETY: A movable zero-initialized allocation is required by SetClipboardData. The
        // lock stays live for the copy, and Memory frees it on every unreleased path.
        unsafe {
            let memory = Self(GlobalAlloc(GMEM_MOVEABLE, bytes.len()).ok()?);
            let address = GlobalLock(memory.0).cast::<u8>();
            if address.is_null() {
                return None;
            }
            address.copy_from_nonoverlapping(bytes.as_ptr(), bytes.len());
            let _ = GlobalUnlock(memory.0);
            Some(memory)
        }
    }

    fn duplicate(source: HGLOBAL, available: usize) -> Option<(Self, usize)> {
        // SAFETY: The clipboard retains this enumerated HGLOBAL through size, lock and copy.
        unsafe {
            let size = GlobalSize(source);
            if size == 0 || size > available {
                return None;
            }
            let address = GlobalLock(source).cast::<u8>();
            if address.is_null() {
                return None;
            }
            let copied = Self::from_bytes(std::slice::from_raw_parts(address, size));
            let _ = GlobalUnlock(source);
            copied.map(|memory| (memory, size))
        }
    }
}

impl Drop for Memory {
    fn drop(&mut self) {
        // SAFETY: The allocation is exclusively owned until transferred to the clipboard.
        let _ = unsafe { GlobalFree(Some(self.0)) };
    }
}

pub(super) fn sequence() -> u32 {
    // SAFETY: Returns a system clipboard sequence number without borrowing or changing data.
    unsafe { GetClipboardSequenceNumber() }
}

pub(super) fn opener() -> Option<HWND> {
    // SAFETY: This reads metadata about the currently open clipboard. NULL/unknown is refused.
    unsafe { GetOpenClipboardWindow() }.ok()
}

pub(super) fn owner() -> Option<HWND> {
    // SAFETY: GetClipboardOwner returns a handle as metadata, with no borrowed memory.
    unsafe { GetClipboardOwner() }.ok()
}

pub(super) fn owned(owner: HWND) -> bool {
    // SAFETY: This only checks the current HWND owning the clipboard contents.
    self::owner() == Some(owner)
}
