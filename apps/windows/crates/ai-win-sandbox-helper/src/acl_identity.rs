use std::{
    fs::OpenOptions,
    io,
    os::windows::{ffi::OsStringExt, fs::OpenOptionsExt, io::AsRawHandle},
    path::{Path, PathBuf},
    ptr,
};

use windows_sys::Win32::Storage::FileSystem::{
    BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    FILE_ID_DESCRIPTOR, FILE_ID_DESCRIPTOR_0, FILE_READ_ATTRIBUTES, FILE_READ_DATA,
    FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FileIdType, GetFileInformationByHandle,
    GetFinalPathNameByHandleW, OpenFileById,
};

use super::{Id, Object};
use crate::{
    native::{check, owned},
    policy::invalid,
};

impl Object {
    pub(crate) fn reopen(path: &Path, id: Id, write: bool) -> io::Result<Option<Self>> {
        if let Ok(Some(object)) = Self::open_for_update(path, write, true)
            && object.id() == id
        {
            return Ok(Some(object));
        }
        // The old pathname might now belong to another object. In particular SQLite and npm use
        // rename/replacement. Never apply a saved label to the replacement by pathname.
        Self::by_id(path, id, write)
    }

    /// Reopen the same NTFS object after a rename or crash. A drive letter reassignment must
    /// never direct restoration to the same file index on another volume.
    fn by_id(path: &Path, id: Id, write: bool) -> io::Result<Option<Self>> {
        let drive = path
            .ancestors()
            .last()
            .ok_or_else(|| invalid("missing volume root"))?;
        let share = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
        let hint = OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES)
            .share_mode(share)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(drive)?;
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: hint is live and info is writable.
        check(unsafe { GetFileInformationByHandle(hint.as_raw_handle(), &mut info) })?;
        if info.dwVolumeSerialNumber != id.0 {
            return Err(invalid(
                "the NTFS volume required for sandbox recovery is unavailable",
            ));
        }
        let descriptor = FILE_ID_DESCRIPTOR {
            dwSize: size_of::<FILE_ID_DESCRIPTOR>() as u32,
            Type: FileIdType,
            Anonymous: FILE_ID_DESCRIPTOR_0 {
                FileId: id.1 as i64,
            },
        };
        // SAFETY: The volume handle and ID descriptor remain live throughout OpenFileById.
        let file = match owned(unsafe {
            OpenFileById(
                hint.as_raw_handle(),
                &descriptor,
                Self::required_access(write) | FILE_READ_DATA,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                ptr::null(),
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            )
        }) {
            Ok(handle) => std::fs::File::from(handle),
            Err(error) if Object::missing(&error) => return Ok(None),
            Err(error) => return Err(error),
        };
        let object = Self::inspect(file, true)?
            .ok_or_else(|| invalid("sandbox recovery object became a reparse point"))?;
        if object.id() != id {
            return Err(invalid("sandbox recovery file ID differs"));
        }
        Ok(Some(object))
    }

    pub(crate) fn current_path(&self) -> io::Result<PathBuf> {
        // SAFETY: the live handle supports a length query with a null buffer.
        let length = unsafe { GetFinalPathNameByHandleW(self.handle(), ptr::null_mut(), 0, 0) };
        if length == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut text = vec![0u16; length as usize];
        // SAFETY: the output fits the previously queried buffer; retry via the journal if renamed.
        let actual =
            unsafe { GetFinalPathNameByHandleW(self.handle(), text.as_mut_ptr(), length, 0) };
        if actual == 0 || actual >= length {
            return Err(io::Error::last_os_error());
        }
        Ok(std::ffi::OsString::from_wide(&text[..actual as usize]).into())
    }
}
