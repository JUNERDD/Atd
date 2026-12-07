use crate::lifecycle::process::{Attributes, handle, inheritable, own, quote};
pub(super) use atd_install::physical::{directories, directory, identity};
use std::{ffi::OsStr, fs::File, io, os::windows::io::OwnedHandle, path::Path};
use windows::{
    Win32::System::Threading::*,
    core::{HSTRING, PWSTR},
};
pub(super) fn spawn(
    program: &Path,
    args: &[&OsStr],
    verified: &[File],
    gate: &OwnedHandle,
) -> io::Result<OwnedHandle> {
    let (process, _thread) = launch(program, args, verified, gate, None)?;
    Ok(process)
}
pub(super) fn observed(
    program: &Path,
    args: &[&OsStr],
    verified: &[File],
    gate: &OwnedHandle,
    arm: impl FnOnce(&OwnedHandle, &OwnedHandle) -> io::Result<()>,
) -> io::Result<()> {
    let job = super::observing::rollback_job()?;
    let (process, thread) = launch(program, args, verified, gate, Some(&job))?;
    arm(&process, &job)?;
    // SAFETY: The signed observer holds the job and SDK handle before any SDK code runs.
    // A failed resume leaves the process suspended: terminate it and preserve the original shell.
    unsafe {
        if ResumeThread(handle(&thread)) == u32::MAX {
            let error = io::Error::last_os_error();
            TerminateProcess(handle(&process), 1)?;
            return Err(error);
        }
    }
    Ok(())
}
fn launch(
    program: &Path,
    args: &[&OsStr],
    verified: &[File],
    gate: &OwnedHandle,
    job: Option<&OwnedHandle>,
) -> io::Result<(OwnedHandle, OwnedHandle)> {
    if verified.is_empty() {
        return Err(io::Error::other("Missing authenticated update handles."));
    }
    let work = program
        .parent()
        .ok_or_else(|| io::Error::other("Missing updater directory."))?;
    let mut params = vec![program.as_os_str()];
    params.extend_from_slice(args);
    let mut command = quote(&params);
    let mut duplicates: Vec<_> = verified
        .iter()
        .map(inheritable)
        .collect::<io::Result<_>>()?;
    duplicates.push(inheritable(gate)?);
    let raw: Vec<_> = duplicates.iter().map(handle).collect();
    let attr = Attributes::new(1 + u32::from(job.is_some()))?;
    // SAFETY: CreateProcess copies only these verified handle-table entries into the
    // actual updater itself at creation. They stay open after the waiting shell exits.
    // The inherited shares deny replacement throughout Velopack's later file opens.
    unsafe {
        UpdateProcThreadAttribute(
            attr.list,
            0,
            PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
            Some(raw.as_ptr().cast()),
            size_of_val(raw.as_slice()),
            None,
            None,
        )?;
        let assigned = job.map(handle);
        if let Some(job_handle) = &assigned {
            UpdateProcThreadAttribute(
                attr.list,
                0,
                PROC_THREAD_ATTRIBUTE_JOB_LIST as usize,
                Some(std::ptr::from_ref(job_handle).cast()),
                size_of_val(job_handle),
                None,
                None,
            )?;
        }
        let flags = if job.is_some() {
            CREATE_SUSPENDED
        } else {
            PROCESS_CREATION_FLAGS(0)
        };
        let startup = STARTUPINFOEXW {
            StartupInfo: STARTUPINFOW {
                cb: size_of::<STARTUPINFOEXW>() as u32,
                ..Default::default()
            },
            lpAttributeList: attr.list,
        };
        let mut result = PROCESS_INFORMATION::default();
        CreateProcessW(
            &HSTRING::from(program.as_os_str()),
            Some(PWSTR(command.as_mut_ptr())),
            None,
            None,
            true,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW | flags,
            None,
            &HSTRING::from(work.as_os_str()),
            &startup.StartupInfo,
            &mut result,
        )?;
        Ok((own(result.hProcess), own(result.hThread)))
    }
}

#[cfg(test)]
#[path = "handoff_test.rs"]
mod tests;
