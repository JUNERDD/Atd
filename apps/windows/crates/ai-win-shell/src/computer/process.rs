use ai_win_chrome_host::hello;
use ai_win_platform::identity::{
    HeldProcess, current_sid, hold_image, verify_atd, verify_atd_file,
};
use std::{
    ffi::OsStr,
    fs::File,
    io,
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
};
use windows::{
    Win32::{
        Foundation::{DUPLICATE_HANDLE_OPTIONS, DUPLICATE_SAME_ACCESS, DuplicateHandle, HANDLE},
        System::{JobObjects::*, Threading::*},
    },
    core::{HSTRING, PCWSTR, PWSTR},
};

pub(super) fn own(handle: HANDLE) -> OwnedHandle {
    // SAFETY: Callers transfer a newly created handle after a successful Win32 call.
    unsafe { OwnedHandle::from_raw_handle(handle.0) }
}

pub(super) fn handle(value: &impl AsRawHandle) -> HANDLE {
    HANDLE(value.as_raw_handle())
}

pub(super) fn inherit(value: &impl AsRawHandle, access: u32) -> io::Result<OwnedHandle> {
    let mut duplicate = HANDLE::default();
    // SAFETY: The original remains open in the caller; only the duplicated handle is inheritable.
    unsafe {
        DuplicateHandle(
            GetCurrentProcess(),
            handle(value),
            GetCurrentProcess(),
            &mut duplicate,
            access,
            true,
            if access == 0 {
                DUPLICATE_SAME_ACCESS
            } else {
                DUPLICATE_HANDLE_OPTIONS(0)
            },
        )?;
    }
    Ok(own(duplicate))
}

fn owned_job(active_process_limit: Option<u32>) -> io::Result<OwnedHandle> {
    // SAFETY: This unique anonymous job has no inherited handle. Its limits remain live.
    unsafe {
        let job = own(CreateJobObjectW(None, PCWSTR::null())?);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if let Some(limit) = active_process_limit {
            limits.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
            limits.BasicLimitInformation.ActiveProcessLimit = limit;
        }
        SetInformationJobObject(
            handle(&job),
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of_val(&limits) as u32,
        )?;
        Ok(job)
    }
}

struct Attributes {
    list: LPPROC_THREAD_ATTRIBUTE_LIST,
    _allocation: Vec<usize>,
}

impl Attributes {
    fn new(jobs: &[HANDLE; 1], handles: &[HANDLE]) -> io::Result<Self> {
        let mut size = 0;
        let count = if handles.is_empty() { 1 } else { 2 };
        // SAFETY: The first query initializes size only. The allocation, jobs list, and handles
        // slice outlive CreateProcessW and the initialized attribute list's lifetime.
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

pub(super) struct Launch<'a> {
    pub executable: &'a Path,
    pub command_line: &'a mut [u16],
    pub environment: &'a [u16],
    pub working_dir: &'a Path,
    pub active_process_limit: Option<u32>,
    pub no_window: bool,
    pub stdio: Option<[HANDLE; 3]>,
    pub inherited_handles: &'a [HANDLE],
}

pub(super) struct Suspended {
    pub pid: u32,
    pub process: OwnedHandle,
    pub thread: OwnedHandle,
    pub job: OwnedHandle,
}

pub(super) fn spawn_suspended(launch: Launch<'_>) -> io::Result<Suspended> {
    let job = owned_job(launch.active_process_limit)?;
    let jobs = [handle(&job)];
    let attrs = Attributes::new(&jobs, launch.inherited_handles)?;
    let mut startup = STARTUPINFOEXW {
        StartupInfo: STARTUPINFOW {
            cb: size_of::<STARTUPINFOEXW>() as u32,
            ..Default::default()
        },
        lpAttributeList: attrs.list,
    };
    if let Some([stdin, stdout, stderr]) = launch.stdio {
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        startup.StartupInfo.hStdInput = stdin;
        startup.StartupInfo.hStdOutput = stdout;
        startup.StartupInfo.hStdError = stderr;
    }
    let mut flags = EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED;
    if launch.no_window {
        flags |= CREATE_NO_WINDOW;
    }
    let exe = HSTRING::from(launch.executable.as_os_str());
    let cwd = HSTRING::from(launch.working_dir.as_os_str());
    let mut info = PROCESS_INFORMATION::default();
    // SAFETY: All pointers (executable, command_line, environment, working_dir, jobs,
    // inherited_handles, and attrs) outlive CreateProcessW. The child starts suspended with its
    // Job and explicit handle list attached atomically before any child code can execute.
    unsafe {
        CreateProcessW(
            &exe,
            Some(PWSTR(launch.command_line.as_mut_ptr())),
            None,
            None,
            !launch.inherited_handles.is_empty(),
            flags,
            Some(launch.environment.as_ptr().cast()),
            &cwd,
            &startup.StartupInfo,
            &mut info,
        )?;
    }
    drop(attrs);
    Ok(Suspended {
        pid: info.dwProcessId,
        process: own(info.hProcess),
        thread: own(info.hThread),
        job,
    })
}

pub(super) fn resume_thread(thread: &OwnedHandle) -> io::Result<()> {
    // SAFETY: The owned primary thread belongs to a suspended child created in its sealed Job.
    if unsafe { ResumeThread(handle(thread)) } != 1 {
        return Err(io::Error::other("Child process thread did not resume"));
    }
    Ok(())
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

pub(super) fn pinned_sibling(name: &str) -> Result<(PathBuf, File), String> {
    if !matches!(name, hello::EXE | "atd-computer-driver.exe") {
        return Err("Unknown Atd computer executable".into());
    }
    let shell = std::env::current_exe().map_err(|e| e.to_string())?;
    if !shell
        .file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case(hello::SHELL_EXE))
    {
        return Err("The Windows shell layout is unavailable".into());
    }
    let path = shell.with_file_name(name);
    let file = hold_image(&path)
        .and_then(|file| {
            verify_atd_file(&file, &path)?;
            Ok(file)
        })
        .map_err(|e| e.to_string())?;
    Ok((path, file))
}

pub(super) fn local_process(pid: u32) -> io::Result<HeldProcess> {
    HeldProcess::open(pid, &current_sid()?)
}

pub(super) fn verify_launched(pid: u32, path: &Path) -> Result<(), String> {
    let peer = local_process(pid).map_err(|e| e.to_string())?;
    verify_atd(&peer, path).map_err(|e| e.to_string())
}
