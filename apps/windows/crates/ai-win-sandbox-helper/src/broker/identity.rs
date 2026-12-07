use std::{
    fs, io,
    os::windows::io::{AsRawHandle, OwnedHandle},
    path::{Path, PathBuf},
};

use ai_win_platform::identity::{HeldProcess, current_sid, final_nt_name, hold_image, same_name};
use windows_sys::Win32::{
    Foundation::HANDLE,
    System::Threading::{GetProcessId, PROCESS_SYNCHRONIZE},
};

use crate::{
    job::parent_alive,
    native::{parent_of, same_process},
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
        if !same_name(helper.as_os_str(), expected.as_os_str()) {
            return Err(unauthorized());
        }
        Ok(Self {
            node: parent.join("resources").join("node").join("node.exe"),
            shell: parent.join("Atd.exe"),
            helper,
        })
    }

    pub(crate) fn service_shell(&self, service: HANDLE) -> io::Result<OwnedHandle> {
        let sid = current_sid()?;
        verify(service, &self.node, &sid)?;
        let shell = parent_of(service, PROCESS_SYNCHRONIZE)?;
        verify(shell.as_raw_handle(), &self.shell, &sid)?;
        Ok(shell)
    }

    pub(crate) fn peer(&self, peer: HANDLE, parent: HANDLE) -> io::Result<()> {
        let sid = current_sid()?;
        verify(peer, &self.helper, &sid)?;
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

fn verify(process: HANDLE, expected: &Path, sid: &str) -> io::Result<()> {
    if !parent_alive(process)? {
        return Err(unauthorized());
    }
    let held = HeldProcess::open(pid(process), sid).map_err(|_| unauthorized())?;
    if !same_process(held.raw_handle().0, process) {
        return Err(unauthorized());
    }
    let expected_file = hold_image(expected).map_err(|_| unauthorized())?;
    let actual_nt = final_nt_name(&held.file).map_err(|_| unauthorized())?;
    let expected_nt = final_nt_name(&expected_file).map_err(|_| unauthorized())?;
    if !same_name(&actual_nt, &expected_nt) {
        return Err(unauthorized());
    }
    held.ensure_live().map_err(|_| unauthorized())
}

pub(crate) fn unauthorized() -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        "sandbox broker peer identity could not be verified",
    )
}
