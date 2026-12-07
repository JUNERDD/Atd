use std::{
    ffi::{OsStr, OsString},
    io,
    os::windows::{
        ffi::OsStringExt,
        io::{AsRawHandle, OwnedHandle},
    },
    path::{Component, Path, PathBuf, Prefix},
    ptr::null_mut,
};

use windows_sys::Win32::{
    Foundation::{
        ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, ERROR_SHARING_VIOLATION, GENERIC_READ,
        GENERIC_WRITE,
    },
    Storage::FileSystem::{
        CreateFileW, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_SHARE_READ,
        FILE_SHARE_WRITE, GetVolumeInformationByHandleW, OPEN_ALWAYS, QueryDosDeviceW,
        READ_CONTROL,
    },
};

use super::{
    SHARE_ALL, create_private_dir, info, invalid, open_existing, reply,
    storage_acl::PrivateDescriptor,
};
use crate::native::{check, owned, stage, wide};

#[path = "storage_access.rs"]
mod access;
use access::{StorageAccess, safe};

const READ_ACL: u32 = READ_CONTROL | FILE_READ_ATTRIBUTES;
const NO_DELETE: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE;

fn open_dir(dir: &Path) -> io::Result<OwnedHandle> {
    open_existing(dir, READ_ACL, NO_DELETE, true)
}

pub(super) fn parents(dir: &Path) -> io::Result<Vec<OwnedHandle>> {
    open_parents(dir, false)
}

fn open_parents(dir: &Path, create: bool) -> io::Result<Vec<OwnedHandle>> {
    let authority = PrivateDescriptor::new(true)?;
    let drive = drive(dir)?;
    let mut handles = Vec::new();
    let mut paths = dir.ancestors().skip(1).collect::<Vec<_>>();
    paths.reverse();
    if paths.is_empty() {
        return Err(invalid("storage directory cannot be a volume root"));
    }
    local_volume(drive)?;
    for parent in paths {
        let opened = match open_dir(parent) {
            Err(error) if create && !handles.is_empty() && not_found(&error) => {
                create_private_dir(parent, &authority)?;
                secure_directory(parent, &authority)
            }
            result => result,
        };
        let handle = stage("check NTFS ancestor", opened)?;
        if handles.is_empty() {
            require_ntfs(&handle)?;
        }
        stage(
            "check ancestor permissions",
            safe(handle.as_raw_handle(), &authority, StorageAccess::Ancestor),
        )?;
        handles.push(handle);
    }
    Ok(handles)
}

fn drive(dir: &Path) -> io::Result<u8> {
    let mut parts = dir.components();
    let drive = match parts.next() {
        Some(Component::Prefix(prefix)) => match prefix.kind() {
            Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => letter,
            _ => return Err(invalid("storage requires a local drive path")),
        },
        _ => return Err(invalid("storage requires a local drive path")),
    };
    if parts.next() != Some(Component::RootDir) {
        return Err(invalid("storage requires an absolute drive path"));
    }
    for part in parts {
        match part {
            Component::Normal(segment) if !segment.to_string_lossy().contains(':') => {}
            _ => return Err(invalid("storage path contains an invalid segment")),
        }
    }
    Ok(drive)
}

fn local_volume(drive: u8) -> io::Result<()> {
    let dos_name = [u16::from(drive), u16::from(b':'), 0];
    let mut target = [0u16; 4096];
    // SAFETY: dos_name is terminated, and target is a writable buffer of its stated length.
    let used =
        unsafe { QueryDosDeviceW(dos_name.as_ptr(), target.as_mut_ptr(), target.len() as u32) };
    if used == 0 {
        return Err(io::Error::last_os_error());
    }
    let length = target
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(used as usize);
    let target = OsString::from_wide(&target[..length]);
    if !target
        .to_string_lossy()
        .starts_with(r"\Device\HarddiskVolume")
    {
        return Err(invalid(
            "storage requires a local NTFS volume rather than a redirected drive",
        ));
    }
    Ok(())
}

fn require_ntfs(handle: &OwnedHandle) -> io::Result<()> {
    let mut format = [0u16; 16];
    // SAFETY: The volume handle is retained and format is writable. Other outputs are optional.
    check(unsafe {
        GetVolumeInformationByHandleW(
            handle.as_raw_handle(),
            null_mut(),
            0,
            null_mut(),
            null_mut(),
            null_mut(),
            format.as_mut_ptr(),
            format.len() as u32,
        )
    })?;
    if !format.starts_with(&[b'N' as u16, b'T' as u16, b'F' as u16, b'S' as u16, 0]) {
        return Err(invalid(
            "storage requires NTFS file permissions and locking",
        ));
    }
    Ok(())
}

pub(super) fn check_directory_permissions(
    handle: &OwnedHandle,
    identity: &PrivateDescriptor,
) -> io::Result<()> {
    safe(handle.as_raw_handle(), identity, StorageAccess::Directory)
}

pub(super) fn secure_directory(
    dir: &Path,
    identity: &PrivateDescriptor,
) -> io::Result<OwnedHandle> {
    let handle = open_dir(dir)?;
    check_directory_permissions(&handle, identity)?;
    Ok(handle)
}

fn not_found(error: &io::Error) -> bool {
    matches!(error.raw_os_error(), Some(code) if code == ERROR_FILE_NOT_FOUND as i32 || code == ERROR_PATH_NOT_FOUND as i32)
}

fn check_record(file: &Path, identity: &PrivateDescriptor, scope: StorageAccess) -> io::Result<()> {
    match open_existing(file, READ_ACL, SHARE_ALL, false) {
        Ok(handle) => safe(handle.as_raw_handle(), identity, scope),
        Err(error) if not_found(&error) => Ok(()),
        Err(error) => Err(error),
    }
}

pub(super) fn prepare_directory(dir: &Path) -> io::Result<()> {
    let _parents = parents(dir)?;
    let identity = PrivateDescriptor::new(true)?;
    create_private_dir(dir, &identity)?;
    secure_directory(dir, &identity)?;
    Ok(())
}

pub(super) fn service_root(root: &Path, create: bool) -> io::Result<()> {
    let _parents = open_parents(root, create)?;
    let identity = PrivateDescriptor::new(true)?;
    if create {
        create_private_dir(root, &identity)?;
    }
    let _root = stage("check data root", secure_directory(root, &identity))?;
    for file in [
        "service.json",
        "service.lock",
        "endpoint.json",
        ".service-owner",
    ] {
        stage(
            file,
            check_record(&root.join(file), &identity, StorageAccess::Record),
        )?;
    }
    if !create {
        let auth = root.join("auth");
        let _auth = match secure_directory(&auth, &identity) {
            Ok(handle) => handle,
            Err(error) if not_found(&error) => return Ok(()),
            Err(error) => return Err(error),
        };
        for file in ["token", "plugin-dev-token"] {
            stage(
                file,
                check_record(&auth.join(file), &identity, StorageAccess::Secret),
            )?;
        }
    }
    Ok(())
}

pub(super) fn check_file(file: &Path) -> io::Result<()> {
    let dir = file
        .parent()
        .ok_or_else(|| invalid("storage file requires a directory"))?;
    let _parents = parents(dir)?;
    let identity = PrivateDescriptor::new(true)?;
    let _dir = secure_directory(dir, &identity)?;
    check_record(file, &identity, StorageAccess::Secret)
}

fn sidecar(file: &Path, extension: &str) -> PathBuf {
    let mut name = file.as_os_str().to_os_string();
    name.push(OsStr::new(extension));
    PathBuf::from(name)
}

pub(super) fn lock_file(file: &Path) -> io::Result<()> {
    let dir = file
        .parent()
        .ok_or_else(|| invalid("storage lock requires a directory"))?;
    let _parents = parents(dir)?;
    let identity = PrivateDescriptor::new(true)?;
    let _dir = secure_directory(dir, &identity)?;
    // Empty guard databases never write a journal or use WAL. Reject sidecars before opening.
    for extension in ["-journal", "-wal", "-shm"] {
        match std::fs::symlink_metadata(sidecar(file, extension)) {
            Ok(_) => {
                return Err(invalid(
                    "unexpected SQLite sidecar in the Windows lock directory",
                ));
            }
            Err(error) if not_found(&error) => {}
            Err(error) => return Err(error),
        }
    }
    let descriptor = PrivateDescriptor::new(false)?;
    let path = wide(file);
    // SAFETY: Path is NUL-terminated, and the descriptor lives through CreateFileW.
    let file = match owned(unsafe {
        CreateFileW(
            path.as_ptr(),
            GENERIC_READ | GENERIC_WRITE,
            SHARE_ALL,
            &descriptor.attributes(),
            OPEN_ALWAYS,
            FILE_FLAG_OPEN_REPARSE_POINT,
            null_mut(),
        )
    }) {
        Ok(file) => file,
        Err(error) if error.raw_os_error() == Some(ERROR_SHARING_VIOLATION as i32) => {
            return reply("busy");
        }
        Err(error) => return Err(error),
    };
    let details = info(file.as_raw_handle(), false)?;
    safe(file.as_raw_handle(), &descriptor, StorageAccess::Record)?;
    if details.nFileSizeHigh != 0 || details.nFileSizeLow != 0 {
        return Err(invalid("the Windows lock marker must be empty"));
    }
    reply("ready")
}
