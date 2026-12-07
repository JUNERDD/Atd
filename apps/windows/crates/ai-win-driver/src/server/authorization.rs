use ai_win_chrome_host::identity::{HeldProcess, current_sid, io_error, same_name, verify_atd};
use ai_win_driver_kit::{DriverFailure, DriverRefusalCode};
use std::{ffi::OsStr, io};
use windows::Win32::{
    Foundation::{CompareObjectHandles, HANDLE},
    System::{
        Console::{GetStdHandle, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE},
        JobObjects::*,
        Pipes::{GetNamedPipeClientProcessId, GetNamedPipeServerProcessId},
        Threading::GetCurrentProcess,
    },
};

pub(crate) struct Shell {
    parent: HeldProcess,
    _driver: HeldProcess,
}

impl Shell {
    pub(super) fn authenticate() -> io::Result<Self> {
        let sid = current_sid()?;
        let driver = HeldProcess::open(std::process::id(), &sid)?;
        let parent = driver.parent(&sid)?;
        let (input, output) = standard_handles()?;
        check_transport(input, output, parent.pid)?;
        check_job(driver.pid)?;
        let name = OsStr::new("atd-computer-driver.exe");
        if !driver
            .path
            .file_name()
            .is_some_and(|actual| same_name(actual, name))
        {
            return Err(denied());
        }
        verify_atd(&driver, &driver.path.with_file_name(name))?;
        verify_atd(&parent, &driver.path.with_file_name("Atd.exe"))?;
        Ok(Self {
            parent,
            _driver: driver,
        })
    }

    pub(crate) fn check(&self) -> Result<(), DriverFailure> {
        self.parent.ensure_live().map_err(|_| {
            DriverFailure::new(
                DriverRefusalCode::Cancelled,
                "The verified Atd shell stopped",
            )
        })
    }

    pub(super) fn refusal() -> DriverFailure {
        DriverFailure::new(
            DriverRefusalCode::CapabilityUnavailable,
            "The Atd shell connection could not be verified",
        )
    }
}

fn standard_handles() -> io::Result<(HANDLE, HANDLE)> {
    // SAFETY: Called before any driver work. The raw standard handles are borrowed.
    unsafe {
        Ok((
            GetStdHandle(STD_INPUT_HANDLE).map_err(io_error)?,
            GetStdHandle(STD_OUTPUT_HANDLE).map_err(io_error)?,
        ))
    }
}

fn check_transport(input: HANDLE, output: HANDLE, parent: u32) -> io::Result<()> {
    // SAFETY: Both handles are borrowed for these queries. Read the kernel-recorded pipe
    // creator and opener IDs on both inherited streams. Selecting a misleading PPID or
    // connecting to a public pipe belonging to the shell cannot set both IDs.
    unsafe {
        if CompareObjectHandles(input, output).as_bool() {
            return Err(denied());
        }
        for handle in [input, output] {
            let (mut server, mut client) = (0, 0);
            GetNamedPipeServerProcessId(handle, &mut server).map_err(io_error)?;
            GetNamedPipeClientProcessId(handle, &mut client).map_err(io_error)?;
            if server != parent || client != parent {
                return Err(denied());
            }
        }
    }
    Ok(())
}

fn check_job(pid: u32) -> io::Result<()> {
    // SAFETY: The query buffers have the exact documented layouts. A NULL job handle queries
    // this process's immediate job. The real shell holds the job handle, so closing that
    // handle cannot leave this worker alive with an inherited handle of its own.
    unsafe {
        let mut member = false.into();
        IsProcessInJob(GetCurrentProcess(), None, &mut member).map_err(io_error)?;
        if !member.as_bool() {
            return Err(denied());
        }
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        QueryInformationJobObject(
            None,
            JobObjectExtendedLimitInformation,
            (&raw mut limits).cast(),
            size_of_val(&limits) as u32,
            None,
        )
        .map_err(io_error)?;
        let limit = limits.BasicLimitInformation;
        if limit.ActiveProcessLimit != 1
            || !limit
                .LimitFlags
                .contains(JOB_OBJECT_LIMIT_ACTIVE_PROCESS | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)
            || (limit.LimitFlags
                & (JOB_OBJECT_LIMIT_BREAKAWAY_OK | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK))
                .0
                != 0
        {
            return Err(denied());
        }
        let mut members = JOBOBJECT_BASIC_PROCESS_ID_LIST::default();
        QueryInformationJobObject(
            None,
            JobObjectBasicProcessIdList,
            (&raw mut members).cast(),
            size_of_val(&members) as u32,
            None,
        )
        .map_err(io_error)?;
        if members.NumberOfAssignedProcesses != 1
            || members.NumberOfProcessIdsInList != 1
            || members.ProcessIdList != [pid as usize]
        {
            return Err(denied());
        }
    }
    Ok(())
}

fn denied() -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        "The Atd shell connection could not be verified",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::windows::io::AsRawHandle;

    #[test]
    fn stdio_pipe_identity_is_reported_at_both_inherited_ends() {
        let (input, _producer) = io::pipe().unwrap();
        let (_consumer, output) = io::pipe().unwrap();
        let input = HANDLE(input.as_raw_handle());
        let output = HANDLE(output.as_raw_handle());
        let pid = std::process::id();
        check_transport(input, output, pid).unwrap();
        assert!(check_transport(input, output, u32::MAX).is_err());
        assert!(check_transport(input, input, pid).is_err());
    }
}
