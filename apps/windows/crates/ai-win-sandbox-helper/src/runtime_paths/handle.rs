use std::{
    ffi::{OsStr, OsString},
    fs::{File, OpenOptions},
    io,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::OpenOptionsExt,
        io::AsRawHandle,
    },
    path::{Path, PathBuf},
    ptr,
};

use windows_sys::{
    Wdk::{
        Foundation::OBJECT_ATTRIBUTES,
        Storage::FileSystem::{
            FILE_DIRECTORY_FILE, FILE_NON_DIRECTORY_FILE, FILE_OPEN, FILE_OPEN_IF,
            FILE_OPEN_REPARSE_POINT, FILE_SYNCHRONOUS_IO_NONALERT, NtCreateFile,
        },
    },
    Win32::{
        Foundation::{
            OBJ_CASE_INSENSITIVE, OBJ_DONT_REPARSE, RtlNtStatusToDosError, UNICODE_STRING,
        },
        Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT,
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
            FILE_READ_DATA, FILE_SHARE_READ, FILE_SHARE_WRITE, GetFileInformationByHandle,
            GetFinalPathNameByHandleW, GetVolumeInformationByHandleW, SYNCHRONIZE,
        },
        System::IO::IO_STATUS_BLOCK,
    },
};

use crate::{
    acl::object::Id,
    native::{check, equal_path, owned},
    policy::invalid,
};

const SHARE: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE;

pub(super) fn open_volume(path: &Path) -> io::Result<File> {
    let volume = OpenOptions::new()
        // A metadata-only handle does not reserve share access against deletion.
        .access_mode(FILE_READ_ATTRIBUTES | FILE_READ_DATA)
        .share_mode(SHARE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    require_ntfs(&volume)?;
    Ok(volume)
}

pub(super) fn open_relative(
    parent: &File,
    name: &OsStr,
    directory: bool,
    create: bool,
) -> io::Result<File> {
    let mut units = name.encode_wide().collect::<Vec<_>>();
    let length = u16::try_from(units.len() * 2)
        .map_err(|_| invalid("runtime path component is too long"))?;
    let name = UNICODE_STRING {
        Length: length,
        MaximumLength: length,
        Buffer: units.as_mut_ptr(),
    };
    let attrs = OBJECT_ATTRIBUTES {
        Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
        RootDirectory: parent.as_raw_handle(),
        ObjectName: &name,
        Attributes: OBJ_CASE_INSENSITIVE | OBJ_DONT_REPARSE,
        ..Default::default()
    };
    let open = |disposition| {
        let mut output = ptr::null_mut();
        let mut status = IO_STATUS_BLOCK::default();
        // SAFETY: parent is a retained directory handle and the name is exactly one component
        // relative to it. All pointers remain valid during the synchronous call.
        let result = unsafe {
            NtCreateFile(
                &mut output,
                FILE_READ_ATTRIBUTES | FILE_READ_DATA | SYNCHRONIZE,
                &attrs,
                &mut status,
                ptr::null(),
                0,
                SHARE,
                disposition,
                FILE_OPEN_REPARSE_POINT
                    | FILE_SYNCHRONOUS_IO_NONALERT
                    | if directory {
                        FILE_DIRECTORY_FILE
                    } else {
                        FILE_NON_DIRECTORY_FILE
                    },
                ptr::null(),
                0,
            )
        };
        if result < 0 {
            // SAFETY: Conversion accepts any NTSTATUS returned by NtCreateFile.
            let code = unsafe { RtlNtStatusToDosError(result) };
            return Err(io::Error::from_raw_os_error(code as i32));
        }
        owned(output).map(File::from)
    };
    match open(FILE_OPEN) {
        Err(error) if create && error.kind() == io::ErrorKind::NotFound => open(FILE_OPEN_IF),
        result => result,
    }
}

pub(super) fn inspect(file: &File, path: &Path, directory: bool) -> io::Result<Id> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file is retained and info is writable.
    check(unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) })?;
    if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0) != directory
        || (!directory && info.nNumberOfLinks != 1)
        || !equal_path(path.as_os_str(), final_path(file)?.as_os_str())
    {
        return Err(invalid(format!(
            "Windows runtime path redirects: {}",
            path.display()
        )));
    }
    Ok(Id(
        info.dwVolumeSerialNumber,
        (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
    ))
}

pub(super) fn final_path(file: &File) -> io::Result<PathBuf> {
    let handle = file.as_raw_handle();
    // SAFETY: A live handle and null buffer with size zero query the required length.
    let length = unsafe { GetFinalPathNameByHandleW(handle, ptr::null_mut(), 0, 0) };
    if length == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut buffer = vec![0u16; length as usize];
    // SAFETY: file and the sized writable buffer remain live throughout the call.
    let written = unsafe { GetFinalPathNameByHandleW(handle, buffer.as_mut_ptr(), length, 0) };
    if written == 0 || written >= length {
        return Err(io::Error::last_os_error());
    }
    Ok(OsString::from_wide(&buffer[..written as usize]).into())
}

fn require_ntfs(volume: &File) -> io::Result<()> {
    let mut format = [0u16; 16];
    // SAFETY: volume is retained and the filesystem-name output buffer is writable.
    check(unsafe {
        GetVolumeInformationByHandleW(
            volume.as_raw_handle(),
            ptr::null_mut(),
            0,
            ptr::null_mut(),
            ptr::null_mut(),
            ptr::null_mut(),
            format.as_mut_ptr(),
            format.len() as u32,
        )
    })?;
    if !format.starts_with(&[b'N' as u16, b'T' as u16, b'F' as u16, b'S' as u16, 0]) {
        return Err(invalid("Windows runtime paths require a local NTFS drive"));
    }
    Ok(())
}
