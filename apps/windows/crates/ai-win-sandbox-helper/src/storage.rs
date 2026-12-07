use std::{
    ffi::{OsStr, OsString},
    io::{self, Write},
    os::windows::io::{AsRawHandle, OwnedHandle},
    path::Path,
    ptr::{null, null_mut},
};

use windows_sys::Win32::{
    Foundation::{
        ERROR_ALREADY_EXISTS, ERROR_SHARING_VIOLATION, GENERIC_READ, HANDLE, WAIT_OBJECT_0,
        WAIT_TIMEOUT,
    },
    Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, CreateDirectoryW, CreateFileW, FILE_ATTRIBUTE_DIRECTORY,
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_TYPE_DISK,
        GetFileInformationByHandle, GetFileType, OPEN_EXISTING, READ_CONTROL, SYNCHRONIZE,
        WRITE_DAC,
    },
    System::{
        SystemServices::MAXIMUM_ALLOWED,
        Threading::{GetProcessId, WaitForSingleObject},
    },
};

use crate::native::{check, owned, parent_with_access, wide};

#[path = "storage_acl.rs"]
mod storage_acl;
#[path = "storage_authority.rs"]
mod storage_authority;
#[path = "storage_keyring.rs"]
mod storage_keyring;

use storage_acl::PrivateDescriptor;
pub(crate) use storage_acl::current_user_sid;

const SHARE_ALL: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;

pub(crate) fn run(command: &OsStr, args: &[OsString]) -> io::Result<()> {
    match (command.to_str(), args) {
        (Some("storage-private-dir"), [directory]) => protect(directory, true),
        (Some("storage-protect"), [file]) => protect(file, false),
        (Some("storage-check-file"), [file]) => storage_authority::check_file(Path::new(file)),
        (Some("storage-prepare-directory"), [directory]) => {
            storage_authority::prepare_directory(Path::new(directory))
        }
        (Some("storage-prepare-root"), [directory]) => {
            storage_authority::service_root(Path::new(directory), true)
        }
        (Some("storage-check-root"), [directory]) => {
            storage_authority::service_root(Path::new(directory), false)
        }
        (Some("storage-lock-file"), [file]) => storage_authority::lock_file(Path::new(file)),
        (Some("storage-keyring-dir"), []) => storage_keyring::prepare(),
        (Some("storage-pin-dir"), [directory, parent, stop]) => pin_directory(
            Path::new(directory),
            parent_process(parent)?,
            Path::new(stop),
        ),
        _ => Err(invalid("invalid storage command arguments")),
    }
}

fn invalid(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}

fn parent_process(claim: &OsStr) -> io::Result<OwnedHandle> {
    let expected = claim.to_str().and_then(|pid| pid.parse::<u32>().ok());
    let parent = parent_with_access(SYNCHRONIZE)?;
    // SAFETY: parent is a real, verified process handle with limited query access.
    let pid = unsafe { GetProcessId(parent.as_raw_handle()) };
    if pid == 0 || expected != Some(pid) {
        return Err(invalid(
            "storage command requires the actual parent process",
        ));
    }
    Ok(parent)
}

fn info(file: HANDLE, directory: bool) -> io::Result<BY_HANDLE_FILE_INFORMATION> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file is valid, and info is a writable output.
    check(unsafe { GetFileInformationByHandle(file, &mut info) })?;
    // SAFETY: Caller retains file through this check.
    let file_type = unsafe { GetFileType(file) };
    let observed_directory = info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0;
    if file_type != FILE_TYPE_DISK
        || observed_directory != directory
        || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || (!directory && info.nNumberOfLinks != 1)
    {
        return Err(invalid(
            "storage path must be a regular unlinked file or directory",
        ));
    }
    Ok(info)
}

fn open_existing(file: &Path, access: u32, share: u32, directory: bool) -> io::Result<OwnedHandle> {
    if !file.is_absolute() {
        return Err(invalid("storage path must be absolute"));
    }
    let file = wide(file);
    // SAFETY: file is NUL-terminated. OPEN_REPARSE_POINT inspects the actual leaf.
    let handle = owned(unsafe {
        CreateFileW(
            file.as_ptr(),
            access,
            share,
            null(),
            OPEN_EXISTING,
            FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS,
            null_mut(),
        )
    })?;
    info(handle.as_raw_handle(), directory)?;
    Ok(handle)
}

pub(crate) fn create_launch_directory(path: &Path, new: bool) -> io::Result<()> {
    create_directory_with_acl(path, &PrivateDescriptor::new(true)?, new)
}

fn create_private_dir(file: &Path, descriptor: &PrivateDescriptor) -> io::Result<()> {
    create_directory_with_acl(file, descriptor, false)
}

fn create_directory_with_acl(
    file: &Path,
    descriptor: &PrivateDescriptor,
    new: bool,
) -> io::Result<()> {
    if !file.is_absolute() {
        return Err(invalid("storage path must be absolute"));
    }
    let file = wide(file);
    // SAFETY: file is NUL-terminated and descriptor stays alive across CreateDirectoryW.
    if unsafe { CreateDirectoryW(file.as_ptr(), &descriptor.attributes()) } != 0 {
        return Ok(());
    }
    let error = io::Error::last_os_error();
    if !new && error.raw_os_error() == Some(ERROR_ALREADY_EXISTS as i32) {
        return Ok(());
    }
    Err(error)
}

fn protect(file: &OsStr, directory: bool) -> io::Result<()> {
    let file = Path::new(file);
    let descriptor = PrivateDescriptor::new(directory)?;
    let parent = file
        .parent()
        .ok_or_else(|| invalid("storage path requires a parent"))?;
    if directory {
        let _parents = storage_authority::parents(file)?;
        return protect_directory(file, &descriptor);
    }
    let _parents = storage_authority::parents(parent)?;
    let _directory = storage_authority::secure_directory(parent, &PrivateDescriptor::new(true)?)?;
    let handle = open_existing(
        file,
        FILE_READ_ATTRIBUTES | READ_CONTROL | WRITE_DAC,
        SHARE_ALL,
        directory,
    )?;
    descriptor.protect(handle.as_raw_handle())
}

// Use a narrow, shareable observation handle when an existing private directory already matches.
fn protect_directory(dir: &Path, descriptor: &PrivateDescriptor) -> io::Result<()> {
    create_private_dir(dir, descriptor)?;
    let original = open_existing(dir, READ_CONTROL | FILE_READ_ATTRIBUTES, SHARE_ALL, true)?;
    if descriptor.matches(original.as_raw_handle())? {
        return Ok(());
    }
    // SetSecurityInfo on a MAXIMUM_ALLOWED handle changes only this directory. New files
    // inherit its OICI ACE, while previously published children retain their own descriptors.
    let update = open_existing(dir, MAXIMUM_ALLOWED, SHARE_ALL, true)?;
    storage_authority::check_directory_permissions(&update, descriptor)?;
    let before = info(original.as_raw_handle(), true)?;
    let after = info(update.as_raw_handle(), true)?;
    if (
        before.dwVolumeSerialNumber,
        before.nFileIndexHigh,
        before.nFileIndexLow,
    ) != (
        after.dwVolumeSerialNumber,
        after.nFileIndexHigh,
        after.nFileIndexLow,
    ) {
        return Err(invalid("storage directory changed while securing it"));
    }
    descriptor.protect(update.as_raw_handle())?;
    if !descriptor.matches(update.as_raw_handle())? {
        return Err(invalid(
            "storage directory private DACL could not be confirmed",
        ));
    }
    Ok(())
}

fn pin_directory(dir: &Path, parent: OwnedHandle, stop: &Path) -> io::Result<()> {
    if !stop.is_absolute() {
        return Err(invalid("storage pin stop path must be absolute"));
    }
    let _parents = storage_authority::parents(dir)?;
    let descriptor = PrivateDescriptor::new(true)?;
    protect_directory(dir, &descriptor)?;
    // A no-delete directory handle protects the credential paths until the operation returns.
    let pin = match open_existing(
        dir,
        GENERIC_READ | READ_CONTROL,
        FILE_SHARE_READ | FILE_SHARE_WRITE,
        true,
    ) {
        Ok(pin) => pin,
        Err(error) if error.raw_os_error() == Some(ERROR_SHARING_VIOLATION as i32) => {
            return reply("busy");
        }
        Err(error) => return Err(error),
    };
    if !descriptor.matches(pin.as_raw_handle())? {
        return Err(invalid("pinned directory does not have the private DACL"));
    }
    reply("locked")?;
    loop {
        // SAFETY: Parent is a retained process handle with SYNCHRONIZE access.
        match unsafe { WaitForSingleObject(parent.as_raw_handle(), 25) } {
            WAIT_OBJECT_0 => return Ok(()),
            WAIT_TIMEOUT if stop.try_exists()? => return Ok(()),
            WAIT_TIMEOUT => {}
            _ => return Err(io::Error::last_os_error()),
        }
    }
}

fn reply(text: &str) -> io::Result<()> {
    let mut output = io::stdout().lock();
    writeln!(output, "{text}")?;
    output.flush()
}
