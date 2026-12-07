use std::{
    ffi::OsStr,
    io,
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
};
use windows::{
    Win32::{
        Foundation::HANDLE,
        System::{JobObjects::*, Threading::*},
    },
    core::PCWSTR,
};

pub(super) fn own(handle: HANDLE) -> OwnedHandle {
    // SAFETY: Callers transfer a newly created handle after a successful Win32 call.
    unsafe { OwnedHandle::from_raw_handle(handle.0) }
}

pub(super) fn handle(owned: &OwnedHandle) -> HANDLE {
    HANDLE(owned.as_raw_handle())
}

pub(super) fn owned_job() -> io::Result<OwnedHandle> {
    // SAFETY: This unique anonymous job has no inherited handle. Its limits remain live.
    unsafe {
        let job = own(CreateJobObjectW(None, PCWSTR::null())?);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            handle(&job),
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of_val(&limits) as u32,
        )?;
        Ok(job)
    }
}

pub(super) struct Attributes {
    pub list: LPPROC_THREAD_ATTRIBUTE_LIST,
    _allocation: Vec<usize>,
}

impl Attributes {
    pub fn with_job(jobs: &[HANDLE; 1]) -> io::Result<Self> {
        Self::with_handles(jobs, &[])
    }

    pub fn with_handles(jobs: &[HANDLE; 1], handles: &[HANDLE]) -> io::Result<Self> {
        let mut size = 0;
        let count = if handles.is_empty() { 1 } else { 2 };
        // SAFETY: The first query initializes size only. The allocation and jobs list
        // outlive CreateProcessW and the initialized attribute list's lifetime.
        unsafe {
            let _ = InitializeProcThreadAttributeList(None, count, None, &mut size);
            let mut allocation = vec![0usize; size.div_ceil(size_of::<usize>())];
            let list = LPPROC_THREAD_ATTRIBUTE_LIST(allocation.as_mut_ptr().cast());
            InitializeProcThreadAttributeList(Some(list), count, None, &mut size)?;
            let result = Self {
                list,
                _allocation: allocation,
            };
            UpdateProcThreadAttribute(
                list,
                0,
                PROC_THREAD_ATTRIBUTE_JOB_LIST as usize,
                Some(jobs.as_ptr().cast()),
                size_of_val(jobs),
                None,
                None,
            )?;
            if !handles.is_empty() {
                UpdateProcThreadAttribute(
                    list,
                    0,
                    PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                    Some(handles.as_ptr().cast()),
                    size_of_val(handles),
                    None,
                    None,
                )?;
            }
            Ok(result)
        }
    }
}

impl Drop for Attributes {
    fn drop(&mut self) {
        // SAFETY: This attribute list was initialized in our still-live allocation.
        unsafe { DeleteProcThreadAttributeList(self.list) }
    }
}

pub(super) fn command_line(args: &[&OsStr]) -> Vec<u16> {
    let mut result = Vec::new();
    for arg in args {
        if !result.is_empty() {
            result.push(32);
        }
        result.push(34);
        let mut slashes = 0;
        for ch in arg.encode_wide() {
            if ch == 92 {
                slashes += 1;
                continue;
            }
            let count = if ch == 34 { 2 * slashes + 1 } else { slashes };
            result.extend(std::iter::repeat_n(92, count));
            result.push(ch);
            slashes = 0;
        }
        result.extend(std::iter::repeat_n(92, 2 * slashes));
        result.push(34);
    }
    result.push(0);
    result
}

/// The official browser needs the Windows installation and normal user shell folders. Atd's
/// environment variables and the launching process's PATH never cross this boundary.
pub(super) fn system_environment() -> Vec<u16> {
    let mut block = Vec::new();
    for key in [
        "APPDATA",
        "LOCALAPPDATA",
        "PROGRAMDATA",
        "SYSTEMDRIVE",
        "SYSTEMROOT",
        "TEMP",
        "TMP",
        "USERPROFILE",
        "WINDIR",
    ] {
        if let Some(value) = std::env::var_os(key) {
            block.extend(key.encode_utf16());
            block.push(61);
            block.extend(value.encode_wide());
            block.push(0);
        }
    }
    if block.is_empty() {
        block.push(0);
    }
    block.push(0);
    block
}
