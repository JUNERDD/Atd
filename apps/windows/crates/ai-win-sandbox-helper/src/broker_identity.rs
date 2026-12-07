use std::{
    fs, io,
    mem::size_of,
    os::windows::io::{AsRawHandle, OwnedHandle},
    path::{Path, PathBuf},
    ptr,
};

use windows_sys::Win32::{
    Foundation::HANDLE,
    Security::{
        Authorization::ConvertStringSidToSidW, EqualSid, GetTokenInformation, TOKEN_QUERY,
        TOKEN_USER, TokenIsAppContainer, TokenUser,
    },
    System::Threading::{GetProcessId, OpenProcessToken, PROCESS_SYNCHRONIZE},
};

use crate::{
    job::parent_alive,
    native::{Local, check, equal_path, owned, parent_of, process_image, same_process, wide},
    storage::current_user_sid,
};

pub(crate) struct Install {
    helper: PathBuf,
    node: PathBuf,
    shell: PathBuf,
}

impl Install {
    pub(crate) fn paths() -> io::Result<Self> {
        let helper = fs::canonicalize(std::env::current_exe()?)?;
        let parent = helper.parent().ok_or_else(unauthorized)?;
        let expected = parent.join("atd-sandbox-helper.exe");
        if !equal_path(helper.as_os_str(), expected.as_os_str()) {
            return Err(unauthorized());
        }
        Ok(Self {
            node: parent.join("resources").join("node").join("node.exe"),
            shell: parent.join("Atd.exe"),
            helper,
        })
    }

    pub(crate) fn service_shell(&self, service: HANDLE) -> io::Result<OwnedHandle> {
        verify(service, &self.node)?;
        let shell = parent_of(service, PROCESS_SYNCHRONIZE)?;
        verify(shell.as_raw_handle(), &self.shell)?;
        Ok(shell)
    }

    pub(crate) fn peer(&self, peer: HANDLE, parent: HANDLE) -> io::Result<()> {
        verify(peer, &self.helper)?;
        let actual = parent_of(peer, PROCESS_SYNCHRONIZE)?;
        if !same_process(actual.as_raw_handle(), parent) || !parent_alive(parent)? {
            return Err(unauthorized());
        }
        Ok(())
    }
}

pub(crate) fn pid(process: HANDLE) -> u32 {
    // SAFETY: process is a queryable handle or the current process pseudohandle.
    unsafe { GetProcessId(process) }
}

fn verify(process: HANDLE, expected: &Path) -> io::Result<()> {
    if !parent_alive(process)?
        || !equal_path(process_image(process)?.as_os_str(), expected.as_os_str())
    {
        return Err(unauthorized());
    }
    let mut token = ptr::null_mut();
    // SAFETY: Caller retains the process handle and token points to a valid output.
    check(unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) })?;
    let token = owned(token)?;
    let handle = token.as_raw_handle();
    let mut container = 0u32;
    let mut returned = 0;
    // SAFETY: TokenIsAppContainer returns a DWORD into the appropriately sized output.
    check(unsafe {
        GetTokenInformation(
            handle,
            TokenIsAppContainer,
            ptr::from_mut(&mut container).cast(),
            size_of::<u32>() as u32,
            &mut returned,
        )
    })?;
    if container != 0 {
        return Err(unauthorized());
    }
    // SAFETY: A zero-length query returns the size required for the token's user SID.
    unsafe { GetTokenInformation(handle, TokenUser, ptr::null_mut(), 0, &mut returned) };
    if returned < size_of::<TOKEN_USER>() as u32 {
        return Err(io::Error::last_os_error());
    }
    let mut data = vec![0usize; (returned as usize).div_ceil(size_of::<usize>())];
    // SAFETY: The buffer has the size and alignment queried above.
    check(unsafe {
        GetTokenInformation(
            handle,
            TokenUser,
            data.as_mut_ptr().cast(),
            returned,
            &mut returned,
        )
    })?;
    let current = wide(current_user_sid()?);
    let mut sid = Local(ptr::null_mut());
    // SAFETY: The string is terminated and the output is owned by sid after success.
    check(unsafe { ConvertStringSidToSidW(current.as_ptr(), &mut sid.0) })?;
    // SAFETY: Both SIDs remain live in the token buffer and local allocation.
    if unsafe { EqualSid((*data.as_ptr().cast::<TOKEN_USER>()).User.Sid, sid.0) } == 0 {
        return Err(unauthorized());
    }
    Ok(())
}

pub(crate) fn unauthorized() -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        "sandbox broker peer identity could not be verified",
    )
}
