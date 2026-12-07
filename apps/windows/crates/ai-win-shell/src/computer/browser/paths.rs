use std::{
    ffi::OsString,
    fs::{File, OpenOptions},
    io,
    os::windows::{ffi::OsStringExt, fs::OpenOptionsExt, io::AsRawHandle},
    path::{Component, Path, PathBuf, Prefix},
};
use windows::Win32::{
    Foundation::HANDLE,
    Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_NAME_NORMALIZED, FILE_SHARE_READ, FILE_SHARE_WRITE,
        GetFinalPathNameByHandleW,
    },
};

pub(super) fn clean_local(path: &Path) -> bool {
    let mut parts = path.components();
    matches!(parts.next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
        && matches!(parts.next(), Some(Component::RootDir))
        && parts.all(
            |part| matches!(part, Component::Normal(name) if !name.to_string_lossy().contains(':')),
        )
        && !path
            .as_os_str()
            .to_string_lossy()
            .split(['/', '\\'])
            .any(|p| matches!(p, "." | ".."))
}

pub(super) fn same_path(a: &Path, b: &Path) -> bool {
    let mut left = a.components();
    let mut right = b.components();
    loop {
        match (left.next(), right.next()) {
            (Some(ca), Some(cb)) => {
                if std::mem::discriminant(&ca) != std::mem::discriminant(&cb)
                    || !ai_win_platform::identity::same_name(ca.as_os_str(), cb.as_os_str())
                {
                    return false;
                }
            }
            (None, None) => return true,
            _ => return false,
        }
    }
}

pub(super) fn fixed_root(path: &Path) -> io::Result<(PathBuf, File)> {
    if !clean_local(path) {
        return Err(io::Error::other(
            "Expected an absolute local Windows directory",
        ));
    }
    let file = OpenOptions::new()
        .read(true)
        .share_mode((FILE_SHARE_READ | FILE_SHARE_WRITE).0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0)
        .open(path)?;
    if !file.metadata()?.is_dir() {
        return Err(io::Error::other("Expected a directory"));
    }
    Ok((final_path(&file)?, file))
}

pub(super) fn fixed_file(expected: &Path) -> io::Result<File> {
    if !clean_local(expected) {
        return Err(io::Error::other("Expected an absolute local Windows file"));
    }
    let file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .open(expected)?;
    if !file.metadata()?.is_file() || !same_path(&final_path(&file)?, expected) {
        return Err(io::Error::other("File path changed or is redirected"));
    }
    Ok(file)
}

pub(super) fn final_path(file: &File) -> io::Result<PathBuf> {
    let mut buf = vec![0u16; 32768];
    // SAFETY: The open file handle and writable output buffer live through the Win32 call.
    let size = unsafe {
        GetFinalPathNameByHandleW(HANDLE(file.as_raw_handle()), &mut buf, FILE_NAME_NORMALIZED)
    } as usize;
    if size < 7 || size >= buf.len() || !buf.starts_with(&[92, 92, 63, 92]) {
        return Err(io::Error::other("Windows file path could not be verified"));
    }
    let result = PathBuf::from(OsString::from_wide(&buf[4..size]));
    if !clean_local(&result) {
        return Err(io::Error::other(
            "Windows file resolved outside the local volume",
        ));
    }
    Ok(result)
}
