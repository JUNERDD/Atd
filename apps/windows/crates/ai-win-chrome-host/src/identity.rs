use sha2::{Digest, Sha256};
use std::{
    ffi::{OsStr, OsString},
    fs::{File, OpenOptions},
    io::{self, Read, Seek, SeekFrom},
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::OpenOptionsExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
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
        Storage::FileSystem::{FILE_SHARE_READ, GetFinalPathNameByHandleW, VOLUME_NAME_NT},
        System::Threading::*,
    },
    core::PWSTR,
};

use super::{dev_receipt, hello::valid_parent_time, product, signer::trusted_signer};

#[path = "arc_package.rs"]
mod arc_package;
#[path = "browser_install.rs"]
mod browser_install;

#[derive(Debug)]
pub struct HeldProcess {
    handle: OwnedHandle,
    pub pid: u32,
    pub path: PathBuf,
    pub file: File,
    pub created: u64,
}

#[derive(Clone, Debug)]
pub struct BrowserIdentity {
    pub vendor: &'static str,
    pub label: &'static str,
    pub fingerprint: String,
}

pub fn denied() -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        "Native Messaging peer identity could not be verified",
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
    sid(unsafe { GetCurrentProcess() })
}

fn sid(process: HANDLE) -> io::Result<String> {
    // SAFETY: Token information is read into an aligned buffer of the queried size,
    // then its live SID is converted to an owned Unicode string.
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

fn context(process: HANDLE) -> io::Result<(u32, u32)> {
    // SAFETY: These TokenInformation classes return DWORD values into our initialized storage.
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

pub fn hold_image(path: &Path) -> io::Result<File> {
    OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .open(path)
}

impl HeldProcess {
    pub fn open(pid: u32, expected_sid: &str) -> io::Result<Self> {
        if pid == 0 {
            return Err(denied());
        }
        // SAFETY: All Win32 process calls use the query-only retained handle.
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
        if sid(raw)? != expected_sid || context(raw)? != context(current)? {
            return Err(denied());
        }
        let path = process_name(raw, PROCESS_NAME_FORMAT(0))?;
        let file = hold_image(&path)?;
        let native_name = process_name(raw, PROCESS_NAME_NATIVE)?;
        if !same_name(native_name.as_os_str(), &file_name(&file)?) {
            return Err(denied());
        }
        let mut created = FILETIME::default();
        let mut exit = FILETIME::default();
        let mut kernel = FILETIME::default();
        let mut user = FILETIME::default();
        // SAFETY: Output pointers are distinct, writable FILETIME objects.
        unsafe { GetProcessTimes(raw, &mut created, &mut exit, &mut kernel, &mut user) }
            .map_err(io_error)?;
        let result = Self {
            handle,
            pid,
            path,
            file,
            created: (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime),
        };
        result.ensure_live()?;
        Ok(result)
    }

    pub fn parent(&self, expected_sid: &str) -> io::Result<Self> {
        let result = Self::open(parent_pid(self.raw())?, expected_sid)?;
        if !valid_parent_time(result.created, self.created) {
            return Err(denied());
        }
        self.ensure_live()?;
        Ok(result)
    }

    pub fn is_same_process(&self, other: &Self) -> bool {
        // SAFETY: Both owned handles remain live for this comparison of their kernel objects.
        unsafe { CompareObjectHandles(self.raw(), other.raw()).as_bool() }
    }

    pub fn has_exited(&self) -> bool {
        // SAFETY: The stable handle refers to the original synchronizable process object.
        unsafe { WaitForSingleObject(self.raw(), 0) == WAIT_OBJECT_0 }
    }

    pub fn ensure_live(&self) -> io::Result<()> {
        // SAFETY: We hold a synchronizable reference to the original process object.
        if unsafe { WaitForSingleObject(self.raw(), 0) } == WAIT_TIMEOUT {
            Ok(())
        } else {
            Err(denied())
        }
    }

    fn raw(&self) -> HANDLE {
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

fn process_name(raw: HANDLE, flags: PROCESS_NAME_FORMAT) -> io::Result<PathBuf> {
    let mut units = vec![0; 32_767];
    let mut length = units.len() as u32;
    // SAFETY: The mutable buffer and length can hold the process image path.
    unsafe { QueryFullProcessImageNameW(raw, flags, PWSTR(units.as_mut_ptr()), &mut length) }
        .map_err(io_error)?;
    Ok(PathBuf::from(OsString::from_wide(
        &units[..length as usize],
    )))
}

fn file_name(file: &File) -> io::Result<OsString> {
    let mut units = vec![0; 32_767];
    // SAFETY: The file lives throughout the call and the buffer is writable.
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
    // SAFETY: Both UTF-16 slices remain live for the comparison.
    unsafe { CompareStringOrdinal(&left, &right, true) == CSTR_EQUAL }
}

pub fn verify_atd(peer: &HeldProcess, expected: &Path) -> io::Result<()> {
    let expected_file = hold_image(expected)?;
    if !same_name(&file_name(&peer.file)?, &file_name(&expected_file)?) {
        return Err(denied());
    }
    verify_atd_file(&peer.file, expected)?;
    peer.ensure_live()
}

pub fn verify_atd_file(file: &File, expected: &Path) -> io::Result<()> {
    if cfg!(debug_assertions) {
        let name = expected
            .file_name()
            .and_then(OsStr::to_str)
            .ok_or_else(denied)?;
        let hashes = dev_receipt::hashes(expected)?;
        let hash = hashes.get(name).ok_or_else(denied)?;
        if *hash != image_hash(file)? {
            return Err(denied());
        }
    } else {
        let pin = option_env!("ATD_WINDOWS_PUBLISHER_SHA256").ok_or_else(denied)?;
        if pin.len() != 64
            || !pin.eq_ignore_ascii_case(&trusted_signer(file, expected)?.fingerprint)
        {
            return Err(denied());
        }
    }
    Ok(())
}

fn image_hash(file: &File) -> io::Result<String> {
    let mut digest = Sha256::new();
    let mut buffer = [0; 65_536];
    let mut file = file;
    file.seek(SeekFrom::Start(0))?;
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            return Ok(format!("{:x}", digest.finalize()));
        }
        digest.update(&buffer[..read]);
    }
}

pub fn verified_browser(file: &File, path: &Path) -> io::Result<BrowserIdentity> {
    let basename = path
        .file_name()
        .and_then(OsStr::to_str)
        .ok_or_else(denied)?;
    if !matches!(
        basename.to_ascii_lowercase().as_str(),
        "chrome.exe" | "msedge.exe" | "brave.exe"
    ) {
        return Err(denied());
    }
    let named = hold_image(path)?;
    let held_path = file_name(file)?;
    if !same_name(&held_path, &file_name(&named)?) {
        return Err(denied());
    }
    let signer = trusted_signer(file, path)?;
    let version = product::held_version(file)?;
    let product = product::identify(basename, &signer.organization, &version).ok_or_else(denied)?;
    if let Some(install_path) = product.install_path
        && !browser_install::standard_install(&held_path, install_path)
    {
        return Err(denied());
    }
    Ok(BrowserIdentity {
        vendor: product.vendor,
        label: product.label,
        fingerprint: signer.fingerprint,
    })
}
