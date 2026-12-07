use ai_win_driver_kit::DriverTarget;
use std::{
    io,
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::Path,
    process::ExitStatus,
};
use windows::{
    Win32::{
        Foundation::*,
        System::{JobObjects::*, Threading::*},
    },
    core::{HSTRING, PWSTR},
};

pub struct Process {
    handle: OwnedHandle,
    job: OwnedHandle,
}

impl Process {
    pub fn spawn(
        path: &Path,
        grant: Option<(DriverTarget, bool)>,
        restricted_job: bool,
    ) -> io::Result<(Self, io::PipeWriter, io::PipeReader, io::PipeReader)> {
        let (read, stdin) = io::pipe()?;
        let (stdout, write) = io::pipe()?;
        let (stderr, errors) = io::pipe()?;
        let inherited = [inherit(&read)?, inherit(&write)?, inherit(&errors)?];
        let handles = inherited.each_ref().map(raw);
        let env = environment(grant);
        let mut command: Vec<_> = "\""
            .encode_utf16()
            .chain(path.as_os_str().encode_wide())
            .chain([34, 0])
            .collect();
        // SAFETY: The initialized attribute list and all referenced storage outlive process
        // creation. The fixture authorizes only its own synthetic HWND and suspends the worker
        // until it is in the same kind of single-process job used for real launches.
        unsafe {
            let job = owned(CreateJobObjectW(None, None)?);
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if restricted_job {
                limits.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
                limits.BasicLimitInformation.ActiveProcessLimit = 1;
            }
            SetInformationJobObject(
                raw(&job),
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of_val(&limits) as u32,
            )?;

            let attrs = Attributes::new()?;
            let jobs = [raw(&job)];
            for (key, items) in [
                (PROC_THREAD_ATTRIBUTE_JOB_LIST, jobs.as_slice()),
                (PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles.as_slice()),
            ] {
                UpdateProcThreadAttribute(
                    attrs.list,
                    0,
                    key as usize,
                    Some(items.as_ptr().cast()),
                    size_of_val(items),
                    None,
                    None,
                )?;
            }
            let start = STARTUPINFOEXW {
                StartupInfo: STARTUPINFOW {
                    cb: size_of::<STARTUPINFOEXW>() as u32,
                    dwFlags: STARTF_USESTDHANDLES,
                    hStdInput: handles[0],
                    hStdOutput: handles[1],
                    hStdError: handles[2],
                    ..Default::default()
                },
                lpAttributeList: attrs.list,
            };
            let mut info = PROCESS_INFORMATION::default();
            CreateProcessW(
                &HSTRING::from(path.as_os_str()),
                Some(PWSTR(command.as_mut_ptr())),
                None,
                None,
                true,
                EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED,
                Some(env.as_ptr().cast()),
                &HSTRING::from(path.parent().unwrap().as_os_str()),
                &start.StartupInfo,
                &mut info,
            )?;
            let process = Self {
                handle: owned(info.hProcess),
                job,
            };
            let thread = owned(info.hThread);
            if ResumeThread(raw(&thread)) != 1 {
                return Err(io::Error::last_os_error());
            }
            Ok((process, stdin, stdout, stderr))
        }
    }

    pub fn try_wait(&self) -> io::Result<Option<ExitStatus>> {
        use std::os::windows::process::ExitStatusExt;
        // SAFETY: The wait and read use the original owned process reference.
        unsafe {
            match WaitForSingleObject(raw(&self.handle), 0) {
                WAIT_TIMEOUT => Ok(None),
                WAIT_OBJECT_0 => {
                    let mut code = 0;
                    GetExitCodeProcess(raw(&self.handle), &mut code)?;
                    Ok(Some(ExitStatus::from_raw(code)))
                }
                _ => Err(io::Error::last_os_error()),
            }
        }
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        // SAFETY: Owned job and process handles are valid. The job contains only fixture work.
        unsafe {
            let _ = TerminateJobObject(raw(&self.job), 1);
            let _ = WaitForSingleObject(raw(&self.handle), 1_000);
        }
    }
}

fn environment(grant: Option<(DriverTarget, bool)>) -> Vec<u16> {
    let mut vars = std::collections::BTreeMap::new();
    vars.insert("AI_COMPUTER_DRIVER_GENERATION", "79".to_string());
    if let Ok(root) = std::env::var("SystemRoot") {
        vars.insert("SystemRoot", root);
    }
    if let Some((target, foreground)) = grant {
        vars.insert("AI_COMPUTER_DRIVER_TARGET_PID", target.pid.to_string());
        vars.insert(
            "AI_COMPUTER_DRIVER_TARGET_HWND",
            target.window_id.to_string(),
        );
        vars.insert("AI_COMPUTER_DRIVER_TTL_MS", "30000".to_string());
        vars.insert(
            "AI_COMPUTER_DRIVER_FOREGROUND_ALLOWED",
            u8::from(foreground).to_string(),
        );
    }
    vars.into_iter()
        .flat_map(|(key, value)| {
            format!("{key}={value}")
                .encode_utf16()
                .chain([0])
                .collect::<Vec<_>>()
        })
        .chain([0])
        .collect()
}

struct Attributes {
    list: LPPROC_THREAD_ATTRIBUTE_LIST,
    _storage: Vec<usize>,
}

impl Attributes {
    fn new() -> io::Result<Self> {
        // SAFETY: Initialize first sizes the allocation, and then initializes the aligned list.
        unsafe {
            let mut bytes = 0;
            let _ = InitializeProcThreadAttributeList(None, 2, None, &mut bytes);
            let mut storage = vec![0usize; bytes.div_ceil(size_of::<usize>())];
            let list = LPPROC_THREAD_ATTRIBUTE_LIST(storage.as_mut_ptr().cast());
            InitializeProcThreadAttributeList(Some(list), 2, None, &mut bytes)?;
            Ok(Self {
                list,
                _storage: storage,
            })
        }
    }
}

impl Drop for Attributes {
    fn drop(&mut self) {
        // SAFETY: The initialized allocation remains live until after this call.
        unsafe { DeleteProcThreadAttributeList(self.list) };
    }
}

fn raw(handle: &impl AsRawHandle) -> HANDLE {
    HANDLE(handle.as_raw_handle())
}

fn owned(handle: HANDLE) -> OwnedHandle {
    // SAFETY: Callers transfer freshly returned Win32 handles.
    unsafe { OwnedHandle::from_raw_handle(handle.0) }
}

fn inherit(handle: &impl AsRawHandle) -> io::Result<OwnedHandle> {
    let mut duplicate = HANDLE::default();
    // SAFETY: The source is valid, the process pseudohandle stays live, and the output is local.
    unsafe {
        let process = GetCurrentProcess();
        DuplicateHandle(
            process,
            raw(handle),
            process,
            &mut duplicate,
            0,
            true,
            DUPLICATE_SAME_ACCESS,
        )?;
    }
    Ok(owned(duplicate))
}
