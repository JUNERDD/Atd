use std::{
    collections::BTreeMap,
    ffi::OsString,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Foundation::{HANDLE, WAIT_OBJECT_0},
        System::{JobObjects::*, SystemInformation::GetSystemDirectoryW, Threading::*},
    },
    core::{HSTRING, PCWSTR, PWSTR},
};

pub(super) fn system_directory() -> Result<PathBuf, String> {
    let mut words = vec![0u16; 32768];
    // SAFETY: The OS writes into a live, bounded UTF-16 buffer.
    let length = unsafe { GetSystemDirectoryW(Some(&mut words)) } as usize;
    if length == 0 || length >= words.len() {
        return Err("Cannot establish the Windows system directory.".into());
    }
    Ok(PathBuf::from(OsString::from_wide(&words[..length])))
}

fn environment(temp: &Path, system: &Path) -> Vec<u16> {
    let mut vars: BTreeMap<_, _> = [
        "SYSTEMDRIVE",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "PROGRAMDATA",
        "ALLUSERSPROFILE",
        "PUBLIC",
        "USERNAME",
        "USERDOMAIN",
    ]
    .into_iter()
    .filter_map(|name| std::env::var_os(name).map(|value| (OsString::from(name), value)))
    .collect();
    let windows = system.parent().unwrap_or(system).as_os_str();
    vars.insert("SYSTEMROOT".into(), windows.to_owned());
    vars.insert("WINDIR".into(), windows.to_owned());
    for (name, value) in [
        ("PATH", system.as_os_str().to_owned()),
        ("PATHEXT", ".EXE".into()),
        ("COMSPEC", system.join("cmd.exe").into_os_string()),
        ("TEMP", temp.as_os_str().to_owned()),
        ("TMP", temp.as_os_str().to_owned()),
    ] {
        vars.insert(name.into(), value);
    }
    let mut block = Vec::new();
    for (name, value) in vars {
        block.extend(name.encode_wide());
        block.push(b'=' as u16);
        block.extend(value.encode_wide());
        block.push(0);
    }
    block.push(0);
    block
}

fn handle(owner: &OwnedHandle) -> HANDLE {
    HANDLE(owner.as_raw_handle())
}

pub(super) struct Uninstaller {
    job: OwnedHandle,
    process: OwnedHandle,
    thread: OwnedHandle,
    silent: bool,
}

impl Uninstaller {
    pub(super) fn suspended(
        update: &Path,
        root: &Path,
        temp: &Path,
        silent: bool,
    ) -> Result<Self, String> {
        let system = system_directory()?;
        let mut command = OsString::from("\"");
        command.push(update);
        command.push("\" --uninstall");
        if silent {
            command.push(" --silent");
        }
        let mut command: Vec<u16> = command.encode_wide().chain([0]).collect();
        let env = environment(temp, &system);
        let (job, process, thread) = launch(update, root, &mut command, &env)?;
        Ok(Self {
            job,
            process,
            thread,
            silent,
        })
    }

    pub(super) fn finish(self) -> Result<(), String> {
        // SAFETY: The thread is the child returned suspended after joining the owned job.
        if unsafe { ResumeThread(handle(&self.thread)) } == u32::MAX {
            return Err("Cannot start the contained Atd uninstaller.".into());
        }
        let deadline = Instant::now() + Duration::from_secs(if self.silent { 120 } else { 630 });
        let outcome = wait(&self.job, &self.process, deadline);
        if outcome.is_err() {
            // SAFETY: The worker owns the job; breakaway is disabled. Wait for the terminating
            // descendants before releasing the per-installation lock that Setup shares.
            unsafe { TerminateJobObject(handle(&self.job), 1) }
                .map_err(|error| error.to_string())?;
            drain(&self.job, None)?;
        }
        outcome
    }
}

fn launch(
    update: &Path,
    root: &Path,
    args: &mut [u16],
    env: &[u16],
) -> Result<(OwnedHandle, OwnedHandle, OwnedHandle), String> {
    // SAFETY: Only newly returned handles are transferred to RAII. The process starts suspended
    // and cannot create a descendant before joining the job. This job does not allow breakaway.
    unsafe {
        let job = CreateJobObjectW(None, PCWSTR::null()).map_err(|error| error.to_string())?;
        let job = OwnedHandle::from_raw_handle(job.0);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            handle(&job),
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of_val(&limits) as u32,
        )
        .map_err(|error| error.to_string())?;
        let startup = STARTUPINFOW {
            cb: size_of::<STARTUPINFOW>() as u32,
            ..Default::default()
        };
        let mut info = PROCESS_INFORMATION::default();
        CreateProcessW(
            &HSTRING::from(update.as_os_str()),
            Some(PWSTR(args.as_mut_ptr())),
            None,
            None,
            false,
            CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT,
            Some(env.as_ptr().cast()),
            &HSTRING::from(root.as_os_str()),
            &startup,
            &mut info,
        )
        .map_err(|error| error.to_string())?;
        let process = OwnedHandle::from_raw_handle(info.hProcess.0);
        let thread = OwnedHandle::from_raw_handle(info.hThread.0);
        if let Err(error) = AssignProcessToJobObject(handle(&job), handle(&process)) {
            // This process has not executed any code and has no children to clean up.
            let _ = TerminateProcess(handle(&process), 1);
            let _ = WaitForSingleObject(handle(&process), INFINITE);
            return Err(format!("Cannot contain the Atd uninstaller: {error}"));
        }
        Ok((job, process, thread))
    }
}

fn wait(job: &OwnedHandle, process: &OwnedHandle, deadline: Instant) -> Result<(), String> {
    drain(job, Some(deadline))?;
    let millis = deadline
        .saturating_duration_since(Instant::now())
        .as_millis() as u32;
    let mut status = 0;
    // SAFETY: The process handle remains valid until its exit status is obtained.
    unsafe {
        if WaitForSingleObject(handle(process), millis) != WAIT_OBJECT_0 {
            return Err("The Atd uninstaller has not exited.".into());
        }
        GetExitCodeProcess(handle(process), &mut status).map_err(|error| error.to_string())?;
    }
    if status != 0 {
        return Err(format!("Velopack uninstall exited with code {status}."));
    }
    Ok(())
}

fn drain(job: &OwnedHandle, deadline: Option<Instant>) -> Result<(), String> {
    loop {
        let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        // SAFETY: The job stays live; the requested accounting class matches the output structure.
        unsafe {
            QueryInformationJobObject(
                Some(handle(job)),
                JobObjectBasicAccountingInformation,
                (&raw mut info).cast(),
                size_of_val(&info) as u32,
                None,
            )
        }
        .map_err(|error| error.to_string())?;
        if info.ActiveProcesses == 0 {
            return Ok(());
        }
        if deadline.is_some_and(|until| Instant::now() >= until) {
            return Err(
                "Timed out waiting for Velopack uninstall and its deletion subprocess.".into(),
            );
        }
        std::thread::sleep(Duration::from_millis(40));
    }
}
