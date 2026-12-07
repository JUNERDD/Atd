use std::{
    ffi::OsString,
    fs::{File, OpenOptions},
    os::windows::{
        ffi::OsStringExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Path, PathBuf},
};
use windows::Win32::{
    Foundation::HANDLE,
    Storage::FileSystem::*,
    System::Com::CoTaskMemFree,
    UI::Shell::{FOLDERID_LocalAppData, KF_FLAG_DEFAULT, SHGetKnownFolderPath},
};
pub fn identity(path: &Path, file: &File, directory: bool) -> Result<(), String> {
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
        || (directory && !meta.is_dir())
        || (!directory && !meta.is_file())
    {
        return Err(format!("Unexpected redirected update object: {path:?}."));
    }
    let mut buf = vec![0u16; 32768];
    // SAFETY: The handle stays open while the OS returns its normalized DOS path.
    let n = unsafe {
        GetFinalPathNameByHandleW(HANDLE(file.as_raw_handle()), &mut buf, FILE_NAME_NORMALIZED)
    } as usize;
    if n == 0 || n >= buf.len() || Path::new(&OsString::from_wide(&buf[..n])) != path {
        return Err(format!("The open update object does not match {path:?}."));
    }
    Ok(())
}

pub fn directory(path: &Path) -> Result<File, String> {
    let file = OpenOptions::new()
        .access_mode((FILE_READ_ATTRIBUTES | FILE_LIST_DIRECTORY).0)
        .share_mode(FILE_SHARE_READ.0)
        .custom_flags((FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).0)
        .open(path)
        .map_err(|e| format!("Cannot hold update directory {path:?}: {e}"))?;
    identity(path, &file, true)?;
    Ok(file)
}

pub fn directories(path: &Path) -> Result<Vec<File>, String> {
    // Anchor top-down. Win32 paths throughout this transaction are already canonical,
    // including the verbatim drive prefix. The volume root itself cannot be renamed.
    let ancestors: Vec<_> = path.ancestors().filter(|p| p.parent().is_some()).collect();
    ancestors.into_iter().rev().map(directory).collect()
}

pub(super) fn expected_root() -> Result<PathBuf, String> {
    // SAFETY: The OS allocates the known-folder string for the current user.
    unsafe {
        let path = SHGetKnownFolderPath(&FOLDERID_LocalAppData, KF_FLAG_DEFAULT, None)
            .map_err(|e| e.to_string())?;
        let result = path.to_string().map_err(|e| e.to_string());
        CoTaskMemFree(Some(path.0.cast()));
        let local = PathBuf::from(result?)
            .canonicalize()
            .map_err(|e| e.to_string())?;
        Ok(local.join("Atd"))
    }
}
