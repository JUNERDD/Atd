#[cfg_attr(not(windows), allow(dead_code))]
mod bounded_io;
#[cfg(windows)]
mod copy;
pub(super) mod queue;

#[cfg(windows)]
use {
    super::{Medium, supports},
    ai_win_core::capabilities::files::safe_name,
    bounded_io::Error,
    copy::copy_contents,
    std::{
        cell::Cell,
        fs::{self, File, OpenOptions},
        mem::{offset_of, size_of},
        path::PathBuf,
        time::{Duration, Instant},
    },
    tempfile::TempDir,
    windows::Win32::{
        Storage::FileSystem::{
            FILE_ATTRIBUTE_DEVICE, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT,
        },
        System::{Com::IDataObject, DataExchange::RegisterClipboardFormatW},
        UI::Shell::{
            CFSTR_FILECONTENTS, CFSTR_FILEDESCRIPTORW, FD_ATTRIBUTES, FD_FILESIZE, FILEDESCRIPTORW,
            FILEGROUPDESCRIPTORW,
        },
    },
};

// Match the shell's resource import limit. Bound the descriptor group and total staging separately.
#[cfg(windows)]
const MAX_FILES: usize = 10;
#[cfg(windows)]
const MAX_DESCRIPTORS: usize = 128;
#[cfg(windows)]
const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
#[cfg(windows)]
const MAX_DROP_BYTES: u64 = 128 * 1024 * 1024;
#[cfg(windows)]
const MAX_DROP_TIME: Duration = Duration::from_secs(20);
#[cfg(windows)]
const HEADER_BYTES: usize = offset_of!(FILEGROUPDESCRIPTORW, fgd);
#[cfg(windows)]
const DESCRIPTOR_BYTES: usize = size_of::<FILEDESCRIPTORW>();
#[cfg(windows)]
const MAX_DESCRIPTOR_BYTES: usize = HEADER_BYTES + MAX_DESCRIPTORS * DESCRIPTOR_BYTES;

#[cfg(windows)]
#[derive(Debug)]
pub struct ImportedPaths {
    pub paths: Vec<PathBuf>,
    pub failures: Vec<ImportFailure>,
    // The import worker needs the files until the service has copied them.
    _staging: Option<TempDir>,
}

#[cfg(windows)]
impl From<Vec<PathBuf>> for ImportedPaths {
    fn from(paths: Vec<PathBuf>) -> Self {
        Self {
            paths,
            failures: Vec::new(),
            _staging: None,
        }
    }
}

#[cfg(windows)]
#[derive(Debug)]
pub struct ImportFailure {
    pub name: String,
    pub reason: &'static str,
}

#[cfg(windows)]
impl ImportFailure {
    fn new(name: Option<&str>, failure: Error) -> Self {
        Self {
            name: name.unwrap_or("Dropped file").into(),
            reason: failure.reason(),
        }
    }
}

#[cfg(windows)]
#[derive(Clone, Copy)]
pub(super) struct Formats {
    descriptors: u16,
    contents: u16,
}

#[cfg(windows)]
impl Formats {
    pub(super) fn register() -> Self {
        // SAFETY: Both registered formats are Windows' static, NUL-terminated names.
        unsafe {
            Self {
                descriptors: RegisterClipboardFormatW(CFSTR_FILEDESCRIPTORW) as u16,
                contents: RegisterClipboardFormatW(CFSTR_FILECONTENTS) as u16,
            }
        }
    }

    pub(super) fn offered(self, data: &IDataObject) -> bool {
        self.contents != 0 && supports(data, self.descriptors)
    }

    pub(super) fn offer_count(self, data: &IDataObject) -> u32 {
        use windows::Win32::System::Com::TYMED_HGLOBAL;
        let count = Medium::get_indexed(data, self.descriptors, -1, TYMED_HGLOBAL)
            .ok()
            .and_then(|medium| medium.with_global(MAX_DESCRIPTOR_BYTES, descriptor_count))
            .flatten()
            .and_then(|count| u32::try_from(count).ok());
        count.unwrap_or(1).max(1)
    }

    pub(super) fn receive(self, data: &IDataObject, active: impl Fn() -> bool) -> ImportedPaths {
        let deadline = Instant::now() + MAX_DROP_TIME;
        let cancelled = Cell::new(false);
        let active = || {
            if cancelled.get() || !active() || Instant::now() >= deadline {
                cancelled.set(true);
                return false;
            }
            true
        };
        let descriptors = if active() {
            self.read_descriptors(data)
        } else {
            Err(Error::Cancelled)
        };
        match descriptors {
            Ok(descriptors) => stage(descriptors, &active, |index, file, size, limit| {
                copy_contents(data, self.contents, index, file, size, limit, &active)
            }),
            Err(error) => ImportedPaths {
                failures: vec![ImportFailure::new(None, error)],
                ..Vec::new().into()
            },
        }
    }

    fn read_descriptors(self, data: &IDataObject) -> Result<Vec<Descriptor>, Error> {
        use windows::Win32::System::Com::TYMED_HGLOBAL;
        Medium::get_indexed(data, self.descriptors, -1, TYMED_HGLOBAL)
            .map_err(|error| copy::com_error(error.code()))?
            .with_global(MAX_DESCRIPTOR_BYTES, parse_descriptors)
            .flatten()
            .ok_or(Error::Malformed)
    }
}

#[cfg(windows)]
#[derive(Debug)]
struct Descriptor {
    name: Option<String>,
    size: Option<u64>,
    special: bool,
}

#[cfg(windows)]
fn descriptor_count(bytes: &[u8]) -> Option<usize> {
    let count = u32::from_le_bytes(bytes.get(..size_of::<u32>())?.try_into().ok()?) as usize;
    (count > 0
        && count <= MAX_DESCRIPTORS
        && bytes.len() >= HEADER_BYTES + count * DESCRIPTOR_BYTES)
        .then_some(count)
}

#[cfg(windows)]
fn parse_descriptors(bytes: &[u8]) -> Option<Vec<Descriptor>> {
    let count = descriptor_count(bytes)?;
    Some(
        bytes[HEADER_BYTES..]
            .as_chunks::<DESCRIPTOR_BYTES>()
            .0
            .iter()
            .take(count)
            .map(|bytes| {
                // SAFETY: The corresponding fixed-size descriptor fits in the current chunk. The
                // packed layout contains fixed-width integers and arrays, all valid at any bit pattern.
                let raw = unsafe { bytes.as_ptr().cast::<FILEDESCRIPTORW>().read_unaligned() };
                let units = raw.cFileName;
                let name = units
                    .iter()
                    .position(|&unit| unit == 0)
                    .and_then(|end| String::from_utf16(&units[..end]).ok())
                    .filter(|name| safe_name(name).is_some());
                let size = (raw.dwFlags & FD_FILESIZE.0 as u32 != 0)
                    .then_some((u64::from(raw.nFileSizeHigh) << 32) | u64::from(raw.nFileSizeLow));
                let special = raw.dwFlags & FD_ATTRIBUTES.0 as u32 != 0
                    && raw.dwFileAttributes
                        & (FILE_ATTRIBUTE_DEVICE
                            | FILE_ATTRIBUTE_DIRECTORY
                            | FILE_ATTRIBUTE_REPARSE_POINT)
                            .0
                        != 0;
                Descriptor {
                    name,
                    size,
                    special,
                }
            })
            .collect(),
    )
}

#[cfg(windows)]
fn stage(
    descriptors: Vec<Descriptor>,
    active: &impl Fn() -> bool,
    mut copy: impl FnMut(usize, &mut File, Option<u64>, u64) -> Result<u64, Error>,
) -> ImportedPaths {
    let staging = tempfile::tempdir().map_err(Error::io);
    let mut remaining = MAX_DROP_BYTES;
    let mut paths = Vec::new();
    let mut failures = Vec::new();
    for (index, descriptor) in descriptors.into_iter().enumerate() {
        let candidate = (|| {
            if index >= MAX_FILES {
                return Err(Error::TooMany);
            }
            if !active() {
                return Err(Error::Cancelled);
            }
            let name = descriptor
                .name
                .as_deref()
                .filter(|_| !descriptor.special)
                .ok_or(Error::Unsupported)?;
            let limit = remaining.min(MAX_FILE_BYTES);
            if descriptor.size.is_some_and(|size| size > limit) {
                return Err(Error::TooLarge);
            }
            let staging = staging.as_ref().map_err(|error| *error)?;
            // Separate directories preserve duplicate display names without overwriting.
            let item = staging.path().join(index.to_string());
            fs::create_dir(&item).map_err(Error::io)?;
            let path = item.join(name);
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
                .map_err(Error::io)?;
            let copied = copy(index, &mut file, descriptor.size, limit).and_then(|copied| {
                if copied <= limit {
                    Ok(copied)
                } else {
                    Err(Error::TooLarge)
                }
            });
            drop(file);
            if copied.is_err() {
                let _ = fs::remove_file(&path);
            }
            copied.map(|bytes| (path, bytes))
        })();
        match candidate {
            Ok((path, copied)) => {
                remaining -= copied;
                paths.push(path);
            }
            Err(error) => failures.push(ImportFailure::new(descriptor.name.as_deref(), error)),
        }
    }
    if !active() {
        // Cancellation abandons all file data, including any earlier completed item.
        failures.extend(paths.drain(..).map(|path| {
            ImportFailure::new(
                path.file_name().and_then(|name| name.to_str()),
                Error::Cancelled,
            )
        }));
    }
    let staging = (!paths.is_empty()).then(|| staging.ok()).flatten();
    ImportedPaths {
        paths,
        failures,
        _staging: staging,
    }
}

#[cfg(all(windows, test))]
mod tests;
