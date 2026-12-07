use super::policy;
use crate::lifecycle::process::{Attributes, handle, inheritable, own, quote};
use std::{
    fs::File,
    io::{self, Read},
    os::windows::{ffi::OsStrExt, io::OwnedHandle},
    path::Path,
};
use windows::{
    Win32::{
        Foundation::WAIT_OBJECT_0,
        System::{JobObjects::*, Threading::*},
    },
    core::{HSTRING, PWSTR},
};

pub(super) fn check(image: &Path, locked: &File) -> Result<(), String> {
    atd_install::physical::identity(image, locked, false)?;
    let temporary = tempfile::tempdir().map_err(|e| e.to_string())?;
    let system = atd_install::system_directory()?;
    let windows = system.parent().ok_or("Missing Windows directory.")?;
    let mut env = Vec::new();
    for (name, value) in [
        ("APPDATA", temporary.path()),
        ("LOCALAPPDATA", temporary.path()),
        ("PATH", system.as_path()),
        ("SYSTEMROOT", windows),
        ("TEMP", temporary.path()),
        ("TMP", temporary.path()),
        ("USERPROFILE", temporary.path()),
        ("WINDIR", windows),
    ] {
        env.extend(name.encode_utf16());
        env.push(b'=' as u16);
        env.extend(value.as_os_str().encode_wide());
        env.push(0);
    }
    env.push(0);
    run(
        image,
        &env,
        &temporary.path().canonicalize().map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())
}
fn run(image: &Path, env: &[u16], cwd: &Path) -> io::Result<()> {
    let (reader, writer) = io::pipe()?;
    let null = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open("NUL")?;
    let mut args = quote(&[image.as_os_str(), "--atd-per-user-policy".as_ref()]);
    let (job, child) = {
        let inherited = [inheritable(&writer)?, inheritable(&null)?];
        let handles = inherited.each_ref().map(handle);
        let attr = Attributes::new(2)?;
        // SAFETY: At birth the child receives only stdout and NUL handles, and belongs
        // to a single-process kill-on-close job. No code runs outside containment.
        unsafe {
            let job = own(CreateJobObjectW(None, None)?);
            let raw_job = handle(&job);
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags =
                JOB_OBJECT_LIMIT_ACTIVE_PROCESS | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            limits.BasicLimitInformation.ActiveProcessLimit = 1;
            SetInformationJobObject(
                raw_job,
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of_val(&limits) as u32,
            )?;
            UpdateProcThreadAttribute(
                attr.list,
                0,
                PROC_THREAD_ATTRIBUTE_JOB_LIST as usize,
                Some((&raw const raw_job).cast()),
                size_of_val(&raw_job),
                None,
                None,
            )?;
            UpdateProcThreadAttribute(
                attr.list,
                0,
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                Some(handles.as_ptr().cast()),
                size_of_val(&handles),
                None,
                None,
            )?;
            let startup = STARTUPINFOEXW {
                StartupInfo: STARTUPINFOW {
                    cb: size_of::<STARTUPINFOEXW>() as u32,
                    dwFlags: STARTF_USESTDHANDLES,
                    hStdOutput: handles[0],
                    hStdInput: handles[1],
                    hStdError: handles[1],
                    ..Default::default()
                },
                lpAttributeList: attr.list,
            };
            let mut result = PROCESS_INFORMATION::default();
            CreateProcessW(
                &HSTRING::from(image.as_os_str()),
                Some(PWSTR(args.as_mut_ptr())),
                None,
                None,
                true,
                EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT,
                Some(env.as_ptr().cast()),
                &HSTRING::from(cwd.as_os_str()),
                &startup.StartupInfo,
                &mut result,
            )?;
            drop(own(result.hThread));
            (job, own(result.hProcess))
        }
    };
    drop(writer);
    let status = finish(&job, &child)?;
    let mut bytes = Vec::new();
    reader.take(129).read_to_end(&mut bytes)?;
    policy::per_user_tool(status, &bytes).map_err(io::Error::other)
}
fn finish(job: &OwnedHandle, child: &OwnedHandle) -> io::Result<u32> {
    // SAFETY: The caller retains the job and the actual child object until this returns.
    unsafe {
        if WaitForSingleObject(handle(child), 5000) != WAIT_OBJECT_0 {
            TerminateJobObject(handle(job), 1)?;
            if WaitForSingleObject(handle(child), 5000) != WAIT_OBJECT_0 {
                return Err(io::Error::other(
                    "Could not reap the per-user policy probe.",
                ));
            }
            return Err(io::Error::other("The per-user policy probe timed out."));
        }
        let mut code = 0;
        GetExitCodeProcess(handle(child), &mut code)?;
        Ok(code)
    }
}
