use std::{
    ffi::{OsStr, c_void},
    io,
    mem::size_of,
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
};

use windows::Win32::Foundation::HANDLE as WinHandle;
use windows_sys::Win32::{
    Foundation::{HANDLE, HLOCAL, INVALID_HANDLE_VALUE, LocalFree},
    System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
            TH32CS_SNAPPROCESS,
        },
        Threading::{
            GetCurrentProcess, GetProcessId, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        },
    },
};

pub(crate) fn owned(raw: HANDLE) -> io::Result<OwnedHandle> {
    if raw.is_null() || raw == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: Callers transfer ownership of a valid, newly returned CloseHandle handle.
    Ok(unsafe { OwnedHandle::from_raw_handle(raw) })
}

pub(crate) fn check(ok: i32) -> io::Result<()> {
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

pub(crate) fn status(code: u32) -> io::Result<()> {
    if code == 0 {
        Ok(())
    } else {
        Err(io::Error::from_raw_os_error(code as i32))
    }
}

pub(crate) fn stage<T>(label: &str, outcome: io::Result<T>) -> io::Result<T> {
    outcome.map_err(|error| io::Error::new(error.kind(), format!("{label}: {error}")))
}

pub(crate) fn wide(value: impl AsRef<OsStr>) -> Vec<u16> {
    value.as_ref().encode_wide().chain(Some(0)).collect()
}

pub(crate) struct Local(pub(crate) *mut c_void);

impl Drop for Local {
    fn drop(&mut self) {
        // SAFETY: This is either NULL or an allocation returned by a Win32 local allocation API.
        unsafe { LocalFree(self.0 as HLOCAL) };
    }
}

pub(crate) fn creation_time(process: HANDLE) -> io::Result<u64> {
    ai_win_platform::identity::creation_time(WinHandle(process))
}

pub(crate) fn parent_with_access(access: u32) -> io::Result<OwnedHandle> {
    // SAFETY: GetCurrentProcess always returns the current process pseudohandle.
    parent_of(unsafe { GetCurrentProcess() }, access)
}

pub(crate) fn parent_of(process: HANDLE, access: u32) -> io::Result<OwnedHandle> {
    // SAFETY: These APIs accept the documented snapshot flag and a process handle, respectively.
    let snapshot = owned(unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) })?;
    // SAFETY: Process is a live handle with at least QUERY_LIMITED_INFORMATION.
    let pid = unsafe { GetProcessId(process) };
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    // SAFETY: The snapshot and initialized output buffer are valid.
    check(unsafe { Process32FirstW(snapshot.as_raw_handle(), &mut entry) })?;
    while entry.th32ProcessID != pid {
        // SAFETY: The snapshot and initialized output buffer remain valid.
        check(unsafe { Process32NextW(snapshot.as_raw_handle(), &mut entry) })?;
    }
    // SAFETY: OpenProcess takes a PID and returns an owned handle.
    let parent = owned(unsafe {
        OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | access,
            0,
            entry.th32ParentProcessID,
        )
    })?;
    if creation_time(parent.as_raw_handle())? >= creation_time(process)? {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "parent process already exited",
        ));
    }
    Ok(parent)
}

pub(crate) fn inherit(handle: HANDLE, access: Option<u32>) -> io::Result<OwnedHandle> {
    // SAFETY: GetCurrentProcess returns the current-process pseudohandle.
    let parent = unsafe { GetCurrentProcess() };
    duplicate(handle, parent, access, true).and_then(owned)
}

pub(crate) fn duplicate(
    handle: HANDLE,
    target: HANDLE,
    access: Option<u32>,
    inheritable: bool,
) -> io::Result<HANDLE> {
    use windows_sys::Win32::Foundation::{DUPLICATE_SAME_ACCESS, DuplicateHandle};

    let mut result = std::ptr::null_mut();
    // SAFETY: The source is in the current process; target is a process with duplicate access.
    check(unsafe {
        DuplicateHandle(
            GetCurrentProcess(),
            handle,
            target,
            &mut result,
            access.unwrap_or(0),
            i32::from(inheritable),
            if access.is_none() {
                DUPLICATE_SAME_ACCESS
            } else {
                0
            },
        )
    })?;
    Ok(result)
}

pub(crate) fn same_process(left: HANDLE, right: HANDLE) -> bool {
    // SAFETY: CompareObjectHandles compares kernel objects using two retained real handles.
    unsafe { windows_sys::Win32::Foundation::CompareObjectHandles(left, right) != 0 }
}

pub(crate) fn open_process(pid: u32, access: u32) -> io::Result<OwnedHandle> {
    // SAFETY: OpenProcess accepts the observed PID and returns an owned handle.
    owned(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | access, 0, pid) })
}

pub(crate) fn equal_path(left: &OsStr, right: &OsStr) -> bool {
    ai_win_platform::identity::same_name(left, right)
}
