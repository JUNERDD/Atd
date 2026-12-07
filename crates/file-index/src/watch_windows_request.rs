//! Owns one outstanding overlapped directory read and its native buffers.

use std::cell::UnsafeCell;
use std::io;
use std::mem::{size_of, size_of_val};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::Path;
use std::ptr;
use std::slice;

use windows_sys::Win32::Foundation::{
    ERROR_IO_INCOMPLETE, ERROR_IO_PENDING, ERROR_NOTIFY_ENUM_DIR, INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::Storage::FileSystem::{
    BY_HANDLE_FILE_INFORMATION, CreateFileW, FILE_ATTRIBUTE_DIRECTORY,
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_TAG_INFO, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_FLAG_OVERLAPPED, FILE_ID_INFO, FILE_LIST_DIRECTORY,
    FILE_NOTIFY_CHANGE_ATTRIBUTES, FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME,
    FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_CHANGE_SIZE, FILE_SHARE_DELETE, FILE_SHARE_READ,
    FILE_SHARE_WRITE, FileAttributeTagInfo, FileIdInfo, GetFileInformationByHandle,
    GetFileInformationByHandleEx, OPEN_EXISTING, ReadDirectoryChangesExW, ReadDirectoryChangesW,
    ReadDirectoryNotifyExtendedInformation,
};
use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
use windows_sys::Win32::System::Threading::{CreateEventW, ResetEvent};

use crate::watch_windows_parse::Format;

const EXTENDED_BUFFER: usize = 512 * 1024;
const BASIC_BUFFER: usize = 64 * 1024;
const FILTER: u32 = FILE_NOTIFY_CHANGE_FILE_NAME
    | FILE_NOTIFY_CHANGE_DIR_NAME
    | FILE_NOTIFY_CHANGE_ATTRIBUTES
    | FILE_NOTIFY_CHANGE_SIZE
    | FILE_NOTIFY_CHANGE_LAST_WRITE;

#[derive(Clone, PartialEq, Eq)]
pub(super) struct DirectoryId {
    volume: u64,
    file: u128,
}

pub(super) fn open_directory(path: &Path) -> io::Result<(OwnedHandle, DirectoryId)> {
    let mut name: Vec<u16> = path.as_os_str().encode_wide().collect();
    if name.contains(&0) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "directory contains NUL",
        ));
    }
    name.push(0);
    // SAFETY: the path is NUL-terminated, and all optional pointers are null.
    let raw = unsafe {
        CreateFileW(
            name.as_ptr(),
            FILE_LIST_DIRECTORY,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OVERLAPPED,
            ptr::null_mut(),
        )
    };
    if raw == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: a successful CreateFileW transferred ownership of the handle.
    let directory = unsafe { OwnedHandle::from_raw_handle(raw) };
    let id = directory_id(&directory)?;
    Ok((directory, id))
}

fn directory_id(directory: &OwnedHandle) -> io::Result<DirectoryId> {
    let mut basic = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the live directory and output are both valid.
    if unsafe { GetFileInformationByHandle(directory.as_raw_handle(), &mut basic) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let attributes = basic.dwFileAttributes;
    let reparse_tag = if attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        let mut info = FILE_ATTRIBUTE_TAG_INFO::default();
        // SAFETY: the live directory and the correctly sized attribute tag output are valid.
        if unsafe {
            GetFileInformationByHandleEx(
                directory.as_raw_handle(),
                FileAttributeTagInfo,
                ptr::from_mut(&mut info).cast(),
                size_of::<FILE_ATTRIBUTE_TAG_INFO>() as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        info.ReparseTag
    } else {
        0
    };
    if !real_directory(attributes, reparse_tag) {
        return Err(io::Error::new(
            io::ErrorKind::NotADirectory,
            "watched root no longer names a real directory",
        ));
    }
    let mut id = FILE_ID_INFO::default();
    // SAFETY: the live directory and the correctly sized FileIdInfo output are valid.
    if unsafe {
        GetFileInformationByHandleEx(
            directory.as_raw_handle(),
            FileIdInfo,
            ptr::from_mut(&mut id).cast(),
            size_of::<FILE_ID_INFO>() as u32,
        )
    } != 0
    {
        return Ok(DirectoryId {
            volume: id.VolumeSerialNumber,
            file: u128::from_le_bytes(id.FileId.Identifier),
        });
    }
    Ok(DirectoryId {
        volume: u64::from(basic.dwVolumeSerialNumber),
        file: (u128::from(basic.nFileIndexHigh) << 32) | u128::from(basic.nFileIndexLow),
    })
}

fn real_directory(attributes: u32, reparse_tag: u32) -> bool {
    // IsReparseTagNameSurrogate in the Windows SDK. Cloud Files tags do not redirect names.
    const NAME_SURROGATE: u32 = 0x2000_0000;
    attributes & FILE_ATTRIBUTE_DIRECTORY != 0
        && (attributes & FILE_ATTRIBUTE_REPARSE_POINT == 0 || reparse_tag & NAME_SURROGATE == 0)
}

pub(super) fn event() -> io::Result<OwnedHandle> {
    // SAFETY: an unnamed manual-reset event with default security attributes.
    let raw = unsafe { CreateEventW(ptr::null(), 1, 0, ptr::null()) };
    if raw.is_null() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: a successful CreateEventW transferred ownership of the handle.
    Ok(unsafe { OwnedHandle::from_raw_handle(raw) })
}

pub(super) struct Request {
    pub format: Format,
    pub completion: OwnedHandle,
    directory: OwnedHandle,
    buffer: Box<[UnsafeCell<u32>]>,
    overlapped: Box<UnsafeCell<OVERLAPPED>>,
    pending: bool,
}

impl Request {
    pub fn new(directory: OwnedHandle, format: Format) -> io::Result<Self> {
        let completion = event()?;
        let size = match format {
            Format::Extended => EXTENDED_BUFFER,
            Format::Basic => BASIC_BUFFER,
        };
        Ok(Self {
            format,
            completion,
            directory,
            buffer: (0..size / size_of::<u32>())
                .map(|_| UnsafeCell::new(0))
                .collect(),
            overlapped: Box::new(UnsafeCell::new(OVERLAPPED::default())),
            pending: false,
        })
    }

    pub fn submit(&mut self) -> io::Result<()> {
        assert!(!self.pending);
        let ready = self.completion.as_raw_handle();
        let directory = self.directory.as_raw_handle();
        let overlapped = self.overlapped.get();
        let buffer = self.buffer.as_ptr().cast_mut().cast();
        let size = size_of_val(&*self.buffer) as u32;
        // SAFETY: the owned event and directory are live. The OVERLAPPED and DWORD-aligned
        // buffer stay allocated, with no Rust reads or writes pending kernel completion.
        let queued = unsafe {
            if ResetEvent(ready) == 0 {
                return Err(io::Error::last_os_error());
            }
            overlapped.write(OVERLAPPED {
                hEvent: ready,
                ..OVERLAPPED::default()
            });
            match self.format {
                Format::Extended => ReadDirectoryChangesExW(
                    directory,
                    buffer,
                    size,
                    1,
                    FILTER,
                    ptr::null_mut(),
                    overlapped,
                    None,
                    ReadDirectoryNotifyExtendedInformation,
                ),
                Format::Basic => ReadDirectoryChangesW(
                    directory,
                    buffer,
                    size,
                    1,
                    FILTER,
                    ptr::null_mut(),
                    overlapped,
                    None,
                ),
            }
        };
        if queued == 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(ERROR_IO_PENDING as i32) {
                return Err(error);
            }
        }
        self.pending = true;
        Ok(())
    }

    /// Empty bytes indicate overflow, including a completion that reports ERROR_NOTIFY_ENUM_DIR.
    pub fn received(&mut self) -> io::Result<&[u8]> {
        assert!(self.pending);
        let mut received = 0;
        // SAFETY: this is the OVERLAPPED submitted on the owned directory and a valid count out.
        let complete = unsafe {
            GetOverlappedResult(
                self.directory.as_raw_handle(),
                self.overlapped.get(),
                &mut received,
                0,
            )
        };
        if complete == 0 {
            let error = io::Error::last_os_error();
            self.pending = error.raw_os_error() == Some(ERROR_IO_INCOMPLETE as i32);
            return if error.raw_os_error() == Some(ERROR_NOTIFY_ENUM_DIR as i32) {
                Ok(&[])
            } else {
                Err(error)
            };
        }
        self.pending = false;
        let received = received as usize;
        if received > size_of_val(&*self.buffer) {
            return Ok(&[]);
        }
        // SAFETY: completion ended the kernel's access. All bytes were initialized, and the
        // borrow prevents submitting another request or dropping the buffer while it is read.
        Ok(unsafe { slice::from_raw_parts(self.buffer.as_ptr().cast(), received) })
    }
}

impl Drop for Request {
    fn drop(&mut self) {
        if self.pending {
            let mut ignored = 0;
            let directory = self.directory.as_raw_handle();
            let overlapped = self.overlapped.get();
            // SAFETY: the handles and buffers are still owned here. CancelIoEx can race with
            // normal completion, so always wait for the request before freeing its memory.
            unsafe {
                CancelIoEx(directory, overlapped);
                GetOverlappedResult(directory, overlapped, &mut ignored, 1);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cloud_directories_are_watchable_but_name_surrogates_are_not() {
        // The Cloud Files, mount point (junction), and symbolic link tags from the Windows SDK.
        const CLOUD: u32 = 0x9000_001a;
        const MOUNT_POINT: u32 = 0xa000_0003;
        const SYMLINK: u32 = 0xa000_000c;
        let directory = FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT;
        assert!(real_directory(directory, CLOUD));
        assert!(!real_directory(directory, MOUNT_POINT));
        assert!(!real_directory(directory, SYMLINK));
        assert!(!real_directory(FILE_ATTRIBUTE_REPARSE_POINT, CLOUD));
    }
}
