use std::{
    ffi::{OsStr, OsString},
    fs::OpenOptions,
    io,
    os::windows::{ffi::OsStringExt, fs::OpenOptionsExt},
    path::PathBuf,
};

use windows::{
    Win32::{
        Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        },
        System::Com::CoTaskMemFree,
        UI::Shell::{
            FOLDERID_LocalAppData, FOLDERID_ProgramFiles, FOLDERID_ProgramFilesX64,
            FOLDERID_ProgramFilesX86, KF_FLAG_DEFAULT, SHGetKnownFolderPath,
        },
    },
    core::GUID,
};

use super::{denied, file_name, io_error, same_name};

pub(super) fn standard_install(image_native: &OsStr, relative: &str) -> bool {
    [
        FOLDERID_ProgramFiles,
        FOLDERID_ProgramFilesX86,
        FOLDERID_ProgramFilesX64,
        FOLDERID_LocalAppData,
    ]
    .iter()
    .filter_map(|id| native_root(id).ok())
    .any(|root| same_name(image_native, root.join(relative).as_os_str()))
}

fn native_root(id: &GUID) -> io::Result<PathBuf> {
    // SAFETY: The known-folder identifier is live. Copy the returned path before freeing it.
    let path = unsafe {
        let ptr = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None).map_err(io_error)?;
        if ptr.is_null() {
            return Err(denied());
        }
        let path = PathBuf::from(OsString::from_wide(ptr.as_wide()));
        CoTaskMemFree(Some(ptr.0.cast()));
        path
    };
    let folder = OpenOptions::new()
        .read(true)
        .share_mode((FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE).0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0)
        .open(path)?;
    Ok(PathBuf::from(file_name(&folder)?))
}
