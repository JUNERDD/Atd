#[cfg(windows)]
mod access;
#[cfg(windows)]
mod acl;
#[cfg(windows)]
mod authority;
#[cfg(windows)]
mod keyring;
#[cfg(any(windows, test))]
mod pin;

#[cfg(windows)]
pub(crate) use ai_win_platform::identity::current_sid as current_user_sid;

#[cfg(windows)]
mod win {
    use std::{
        ffi::{OsStr, OsString},
        io::{self, Write},
        os::windows::io::{AsRawHandle, OwnedHandle},
        path::Path,
        ptr::{null, null_mut},
    };

    use windows_sys::Win32::{
        Foundation::{ERROR_ALREADY_EXISTS, HANDLE},
        Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, CreateDirectoryW, CreateFileW, FILE_ATTRIBUTE_DIRECTORY,
            FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
            FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
            FILE_TYPE_DISK, GetFileInformationByHandle, GetFileType, OPEN_EXISTING, READ_CONTROL,
            SYNCHRONIZE, WRITE_DAC,
        },
        System::{SystemServices::MAXIMUM_ALLOWED, Threading::GetProcessId},
    };

    use super::{acl::PrivateDescriptor, authority, keyring, pin};
    use crate::native::{check, owned, parent_with_access, wide};

    pub(super) const SHARE_ALL: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;

    pub(crate) fn run(command: &OsStr, args: &[OsString]) -> io::Result<()> {
        match (command.to_str(), args) {
            (Some("storage-private-dir"), [directory]) => protect(directory, true),
            (Some("storage-protect"), [file]) => protect(file, false),
            (Some("storage-check-file"), [file]) => authority::check_file(Path::new(file)),
            (Some("storage-prepare-directory"), [directory]) => {
                authority::prepare_directory(Path::new(directory))
            }
            (Some("storage-prepare-root"), [directory]) => {
                authority::service_root(Path::new(directory), true)
            }
            (Some("storage-check-root"), [directory]) => {
                authority::service_root(Path::new(directory), false)
            }
            (Some("storage-lock-file"), [file]) => authority::lock_file(Path::new(file)),
            (Some("storage-keyring-dir"), []) => keyring::prepare(),
            (Some("storage-pin-dir"), [directory, parent, event_name]) => {
                pin::pin_directory(Path::new(directory), parent_process(parent)?, event_name)
            }
            (Some("storage-unpin"), [event_name]) => pin::unpin_directory(event_name),
            _ => Err(invalid("invalid storage command arguments")),
        }
    }

    pub(super) fn invalid(message: &'static str) -> io::Error {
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

    pub(super) fn info(file: HANDLE, directory: bool) -> io::Result<BY_HANDLE_FILE_INFORMATION> {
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

    pub(super) fn open_existing(
        file: &Path,
        access: u32,
        share: u32,
        directory: bool,
    ) -> io::Result<OwnedHandle> {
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

    pub(super) fn create_private_dir(
        file: &Path,
        descriptor: &PrivateDescriptor,
    ) -> io::Result<()> {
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
            let _parents = authority::parents(file)?;
            return protect_directory(file, &descriptor);
        }
        let _parents = authority::parents(parent)?;
        let _directory = authority::secure_directory(parent, &PrivateDescriptor::new(true)?)?;
        let handle = open_existing(
            file,
            FILE_READ_ATTRIBUTES | READ_CONTROL | WRITE_DAC,
            SHARE_ALL,
            directory,
        )?;
        descriptor.protect(handle.as_raw_handle())
    }

    // Use a narrow, shareable observation handle when an existing private directory already matches.
    pub(super) fn protect_directory(dir: &Path, descriptor: &PrivateDescriptor) -> io::Result<()> {
        create_private_dir(dir, descriptor)?;
        let original = open_existing(dir, READ_CONTROL | FILE_READ_ATTRIBUTES, SHARE_ALL, true)?;
        if descriptor.matches(original.as_raw_handle())? {
            return Ok(());
        }
        // SetSecurityInfo on a MAXIMUM_ALLOWED handle changes only this directory. New files
        // inherit its OICI ACE, while previously published children retain their own descriptors.
        let update = open_existing(dir, MAXIMUM_ALLOWED, SHARE_ALL, true)?;
        authority::check_directory_permissions(&update, descriptor)?;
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

    pub(super) fn reply(text: &str) -> io::Result<()> {
        let mut output = io::stdout().lock();
        writeln!(output, "{text}")?;
        output.flush()
    }
}

#[cfg(windows)]
use win::{SHARE_ALL, create_private_dir, info, invalid, open_existing, protect_directory, reply};
#[cfg(windows)]
pub(crate) use win::{create_launch_directory, run};
