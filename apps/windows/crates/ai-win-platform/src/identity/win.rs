use std::{
    ffi::{OsStr, OsString},
    fs::{File, OpenOptions},
    io,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::{MetadataExt, OpenOptionsExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
    },
    path::{Path, PathBuf},
};
use windows::{
    Wdk::System::Threading::{NtQueryInformationProcess, ProcessBasicInformation},
    Win32::{
        Foundation::{
            CompareObjectHandles, FILETIME, HANDLE, HLOCAL, LocalFree, WAIT_OBJECT_0, WAIT_TIMEOUT,
        },
        Globalization::{CSTR_EQUAL, CompareStringOrdinal},
        Security::{Authorization::ConvertSidToStringSidW, *},
        Storage::FileSystem::{
            FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
            GetFinalPathNameByHandleW, VOLUME_NAME_NT,
        },
        System::Threading::*,
    },
    core::PWSTR,
};

use super::valid_parent_time;

/// Retained process handle pinned by creation time, open image handle, and verified NT path.
#[derive(Debug)]
pub struct HeldProcess {
    handle: OwnedHandle,
    pub pid: u32,
    pub path: PathBuf,
    pub file: File,
    pub created: u64,
}

impl AsRawHandle for HeldProcess {
    fn as_raw_handle(&self) -> RawHandle {
        self.handle.as_raw_handle()
    }
}

pub fn denied() -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        "Windows peer identity could not be verified",
    )
}

pub fn io_error(error: windows::core::Error) -> io::Error {
    let code = error.code().0 as u32;
    if code >> 16 == 0x8007 {
        io::Error::from_raw_os_error((code & 0xffff) as i32)
    } else {
        io::Error::other(error)
    }
}

pub fn own(raw: HANDLE) -> io::Result<OwnedHandle> {
    if raw.is_invalid() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: Callers transfer a valid, owned, CloseHandle-compatible handle.
    Ok(unsafe { OwnedHandle::from_raw_handle(raw.0) })
}

pub fn current_sid() -> io::Result<String> {
    // SAFETY: GetCurrentProcess returns the current process pseudohandle.
    process_sid(unsafe { GetCurrentProcess() })
}

pub fn process_sid(process: HANDLE) -> io::Result<String> {
    // SAFETY: Token information is read into an aligned buffer of the queried size,
    // then its live SID is converted to an owned Unicode string before freeing.
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(process, TOKEN_QUERY, &mut token).map_err(io_error)?;
        let token = own(token)?;
        let token = HANDLE(token.as_raw_handle());
        let mut size = 0;
        let _ = GetTokenInformation(token, TokenUser, None, 0, &mut size);
        if size < size_of::<TOKEN_USER>() as u32 {
            return Err(io::Error::last_os_error());
        }
        let mut buffer = vec![0usize; (size as usize).div_ceil(size_of::<usize>())];
        GetTokenInformation(
            token,
            TokenUser,
            Some(buffer.as_mut_ptr().cast()),
            size,
            &mut size,
        )
        .map_err(io_error)?;
        let sid = (*buffer.as_ptr().cast::<TOKEN_USER>()).User.Sid;
        let mut result = PWSTR::null();
        ConvertSidToStringSidW(sid, &mut result).map_err(io_error)?;
        let text = result.to_string().map_err(io::Error::other);
        LocalFree(Some(HLOCAL(result.as_ptr().cast())));
        text
    }
}

fn token_context(process: HANDLE) -> io::Result<(u32, u32)> {
    // SAFETY: These TokenInformation classes return DWORD values into initialized storage.
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(process, TOKEN_QUERY, &mut token).map_err(io_error)?;
        let token = own(token)?;
        let query = |class| {
            let mut value = 0u32;
            let mut size = 0;
            GetTokenInformation(
                HANDLE(token.as_raw_handle()),
                class,
                Some((&raw mut value).cast()),
                size_of::<u32>() as u32,
                &mut size,
            )
            .map_err(io_error)?;
            Ok::<_, io::Error>(value)
        };
        if query(TokenIsAppContainer)? != 0 {
            return Err(denied());
        }
        Ok((query(TokenSessionId)?, query(TokenElevation)?))
    }
}

pub fn creation_time(process: HANDLE) -> io::Result<u64> {
    let [mut created, mut exit, mut kernel, mut user] = [FILETIME::default(); 4];
    // SAFETY: Output pointers are distinct, writable FILETIME objects on an open process handle.
    unsafe { GetProcessTimes(process, &mut created, &mut exit, &mut kernel, &mut user) }
        .map_err(io_error)?;
    Ok((u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
}

pub fn hold_image(path: &Path) -> io::Result<File> {
    OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .open(path)
}

pub fn hold_regular_file(path: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .share_mode(FILE_SHARE_READ.0)
        .open(path)?;
    let info = file.metadata()?;
    if !info.is_file() || info.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
        return Err(denied());
    }
    Ok(file)
}

pub fn process_image_path(process: HANDLE) -> io::Result<PathBuf> {
    process_name(process, PROCESS_NAME_WIN32)
}

fn process_name(raw: HANDLE, flags: PROCESS_NAME_FORMAT) -> io::Result<PathBuf> {
    let mut units = vec![0; 32_767];
    let mut length = units.len() as u32;
    // SAFETY: The mutable buffer and length cover the requested Win32 image path.
    unsafe { QueryFullProcessImageNameW(raw, flags, PWSTR(units.as_mut_ptr()), &mut length) }
        .map_err(io_error)?;
    Ok(PathBuf::from(OsString::from_wide(
        &units[..length as usize],
    )))
}

pub fn final_nt_name(file: &File) -> io::Result<OsString> {
    let mut units = vec![0; 32_767];
    // SAFETY: The file handle lives throughout the call and the buffer is writable.
    let length = unsafe {
        GetFinalPathNameByHandleW(HANDLE(file.as_raw_handle()), &mut units, VOLUME_NAME_NT)
    } as usize;
    if length == 0 || length >= units.len() {
        return Err(denied());
    }
    Ok(OsString::from_wide(&units[..length]))
}

pub fn same_name(left: &OsStr, right: &OsStr) -> bool {
    let left = left.encode_wide().collect::<Vec<_>>();
    let right = right.encode_wide().collect::<Vec<_>>();
    // SAFETY: Both UTF-16 slices remain live for the ordinal comparison.
    unsafe { CompareStringOrdinal(&left, &right, true) == CSTR_EQUAL }
}

impl HeldProcess {
    pub fn open(pid: u32, expected_sid: &str) -> io::Result<Self> {
        Self::open_checked(pid, expected_sid, true)
    }

    pub fn open_same_user(pid: u32, expected_sid: &str) -> io::Result<Self> {
        Self::open_checked(pid, expected_sid, false)
    }

    fn open_checked(pid: u32, expected_sid: &str, match_token_context: bool) -> io::Result<Self> {
        if pid == 0 {
            return Err(denied());
        }
        // SAFETY: Query-only + synchronize rights with no handle inheritance.
        let handle = own(unsafe {
            OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                false,
                pid,
            )
        }
        .map_err(io_error)?)?;
        let raw = HANDLE(handle.as_raw_handle());
        // SAFETY: The current process pseudohandle requires no closing.
        let current = unsafe { GetCurrentProcess() };
        if process_sid(raw)? != expected_sid
            || (match_token_context && token_context(raw)? != token_context(current)?)
        {
            return Err(denied());
        }
        let path = process_name(raw, PROCESS_NAME_WIN32)?;
        let file = hold_image(&path)?;
        let native_name = process_name(raw, PROCESS_NAME_NATIVE)?;
        if !same_name(native_name.as_os_str(), &final_nt_name(&file)?) {
            return Err(denied());
        }
        let created = creation_time(raw)?;
        let result = Self {
            handle,
            pid,
            path,
            file,
            created,
        };
        result.ensure_live()?;
        Ok(result)
    }

    pub fn parent(&self, expected_sid: &str) -> io::Result<Self> {
        let result = Self::open(parent_pid(self.raw_handle())?, expected_sid)?;
        if !valid_parent_time(result.created, self.created) {
            return Err(denied());
        }
        self.ensure_live()?;
        Ok(result)
    }

    pub fn is_same_process(&self, other: &Self) -> bool {
        // SAFETY: Both owned handles remain live for kernel object comparison.
        unsafe { CompareObjectHandles(self.raw_handle(), other.raw_handle()).as_bool() }
    }

    pub fn has_exited(&self) -> bool {
        // SAFETY: The retained handle carries SYNCHRONIZE access to the original process.
        unsafe { WaitForSingleObject(self.raw_handle(), 0) == WAIT_OBJECT_0 }
    }

    pub fn is_alive(&self) -> bool {
        // SAFETY: The retained handle carries SYNCHRONIZE access to the original process.
        unsafe { WaitForSingleObject(self.raw_handle(), 0) == WAIT_TIMEOUT }
    }

    pub fn ensure_live(&self) -> io::Result<()> {
        if self.is_alive() {
            Ok(())
        } else {
            Err(denied())
        }
    }

    pub fn raw_handle(&self) -> HANDLE {
        HANDLE(self.handle.as_raw_handle())
    }
}

fn parent_pid(raw: HANDLE) -> io::Result<u32> {
    let mut basic = PROCESS_BASIC_INFORMATION::default();
    // SAFETY: ProcessBasicInformation writes one aligned PROCESS_BASIC_INFORMATION.
    let status = unsafe {
        NtQueryInformationProcess(
            raw,
            ProcessBasicInformation,
            (&raw mut basic).cast(),
            size_of::<PROCESS_BASIC_INFORMATION>() as u32,
            std::ptr::null_mut(),
        )
    };
    status.ok().map_err(io_error)?;
    u32::try_from(basic.InheritedFromUniqueProcessId).map_err(|_| denied())
}
