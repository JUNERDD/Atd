use ai_win_core::supervisor::broker::BROKER_ENV;
use std::{
    collections::BTreeMap,
    env,
    ffi::{OsStr, OsString},
    fs::File,
    io,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
};
use windows::{
    Win32::{
        Foundation::{
            DUPLICATE_SAME_ACCESS, DuplicateHandle, FILETIME, HANDLE, STILL_ACTIVE, WAIT_TIMEOUT,
        },
        System::{JobObjects::*, Threading::*},
    },
    core::{HSTRING, PCWSTR, PWSTR},
};

pub struct Process {
    handle: OwnedHandle,
    job: Option<OwnedHandle>,
    pub pid: u32,
}

pub(super) struct SuspendedService {
    pub process: Process,
    thread: OwnedHandle,
}

impl SuspendedService {
    pub fn resume(self) -> io::Result<Process> {
        // SAFETY: The handle belongs to the service's primary thread, created suspended.
        match unsafe { ResumeThread(handle(&self.thread)) } {
            1 => Ok(self.process),
            u32::MAX => Err(io::Error::last_os_error()),
            _ => Err(io::Error::other("Unexpected service thread suspend count")),
        }
    }
}

pub(crate) fn handle(value: &OwnedHandle) -> HANDLE {
    HANDLE(value.as_raw_handle())
}
pub(crate) fn own(h: HANDLE) -> OwnedHandle {
    // SAFETY: callers transfer a newly created, unique handle on a successful Win32 call.
    unsafe { OwnedHandle::from_raw_handle(h.0) }
}

impl Process {
    pub fn existing(pid: u32) -> io::Result<Self> {
        // SAFETY: Opens only the identified process; handle lifetime is owned by Process.
        let h = unsafe {
            OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                false,
                pid,
            )
        }?;
        Ok(Self {
            handle: own(h),
            job: None,
            pid,
        })
    }
    pub fn alive(&self) -> bool {
        let mut code = 0;
        // SAFETY: handle remains owned and code is writable.
        unsafe {
            GetExitCodeProcess(handle(&self.handle), &mut code).is_ok()
                && code == STILL_ACTIVE.0 as u32
                && WaitForSingleObject(handle(&self.handle), 0) == WAIT_TIMEOUT
        }
    }
    pub fn created(&self) -> io::Result<u64> {
        creation_time(handle(&self.handle))
    }
    pub fn job_contains(&self, peer: &Self) -> io::Result<bool> {
        let job = self
            .job
            .as_ref()
            .ok_or_else(|| io::Error::other("Missing service Job"))?;
        let mut member = windows::core::BOOL::default();
        // SAFETY: The service Job and peer process handles remain owned for the call.
        unsafe { IsProcessInJob(handle(&peer.handle), Some(handle(job)), &mut member)? };
        Ok(member.as_bool())
    }
    pub fn image(&self) -> io::Result<PathBuf> {
        let mut buf = vec![0; 32768];
        let mut n = buf.len() as u32;
        // SAFETY: buf is a writable UTF-16 buffer of n elements.
        unsafe {
            QueryFullProcessImageNameW(
                handle(&self.handle),
                PROCESS_NAME_WIN32,
                PWSTR(buf.as_mut_ptr()),
                &mut n,
            )
        }?;
        // On Windows canonicalize uses GetFinalPathNameByHandleW, resolving junctions.
        std::fs::canonicalize(OsString::from_wide(&buf[..n as usize]))
    }
    pub fn terminate(&self) -> io::Result<()> {
        if self.job.is_none() {
            return Err(io::Error::other(
                "Only the supervised process can be terminated",
            ));
        }
        // SAFETY: This is the original CreateProcessW handle, tied to our service Job.
        unsafe { TerminateProcess(handle(&self.handle), 1)? };
        Ok(())
    }
}

fn creation_time(process: HANDLE) -> io::Result<u64> {
    let [mut created, mut exited, mut kernel, mut user] = [FILETIME::default(); 4];
    // SAFETY: The process handle is open and each FILETIME points to distinct writable storage.
    unsafe { GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user)? };
    Ok(u64::from(created.dwHighDateTime) << 32 | u64::from(created.dwLowDateTime))
}

pub(super) fn fixed_member(root: &Path, relative: &Path) -> io::Result<PathBuf> {
    let expected = root.canonicalize()?.join(relative);
    if expected.canonicalize()? != expected || !expected.is_file() {
        return Err(io::Error::other(
            "Installed file does not resolve to its expected path",
        ));
    }
    Ok(expected)
}

pub(crate) struct Attributes {
    pub(crate) list: LPPROC_THREAD_ATTRIBUTE_LIST,
    _memory: Vec<usize>,
}
impl Attributes {
    pub(crate) fn new(count: u32) -> windows::core::Result<Self> {
        let mut bytes = 0;
        // SAFETY: first call queries the required size; memory is suitably aligned and owned.
        unsafe {
            let _ = InitializeProcThreadAttributeList(None, count, None, &mut bytes);
            let mut memory = vec![0usize; bytes.div_ceil(size_of::<usize>())];
            let list = LPPROC_THREAD_ATTRIBUTE_LIST(memory.as_mut_ptr().cast());
            InitializeProcThreadAttributeList(Some(list), count, None, &mut bytes)?;
            Ok(Self {
                list,
                _memory: memory,
            })
        }
    }
}
impl Drop for Attributes {
    fn drop(&mut self) {
        // SAFETY: The list was initialized on this still-live allocation.
        unsafe { DeleteProcThreadAttributeList(self.list) }
    }
}

pub(crate) fn inheritable(file: &impl AsRawHandle) -> io::Result<OwnedHandle> {
    let mut result = HANDLE::default();
    // SAFETY: Duplicates an open file for inheritance only by the explicit handle list.
    unsafe {
        DuplicateHandle(
            GetCurrentProcess(),
            HANDLE(file.as_raw_handle()),
            GetCurrentProcess(),
            &mut result,
            0,
            true,
            DUPLICATE_SAME_ACCESS,
        )
    }?;
    Ok(own(result))
}

fn environment(bin: &Path, broker_pipe: &str) -> io::Result<Vec<u16>> {
    let mut vars = BTreeMap::new();
    for (k, v) in env::vars_os() {
        let name = k.to_string_lossy().to_ascii_uppercase();
        if !matches!(name.as_str(), "AI_AGENT_DATA_DIR" | "PATH" | BROKER_ENV) {
            vars.insert(name, (k, v));
        }
    }
    let inherited = env::var_os("PATH").unwrap_or_default();
    let path = env::join_paths(std::iter::once(bin.to_owned()).chain(env::split_paths(&inherited)))
        .map_err(io::Error::other)?;
    vars.insert("PATH".into(), ("PATH".into(), path));
    vars.insert(BROKER_ENV.into(), (BROKER_ENV.into(), broker_pipe.into()));
    let mut block = Vec::new();
    for (k, v) in vars.into_values() {
        block.extend(k.encode_wide());
        block.push(61);
        block.extend(v.encode_wide());
        block.push(0);
    }
    block.push(0);
    Ok(block)
}

pub(crate) fn quote(args: &[&OsStr]) -> Vec<u16> {
    let mut out = Vec::new();
    for arg in args {
        if !out.is_empty() {
            out.push(32);
        }
        out.push(34);
        let mut slashes = 0;
        for c in arg.encode_wide() {
            if c == 92 {
                slashes += 1;
                continue;
            }
            let count = if c == 34 { 2 * slashes + 1 } else { slashes };
            out.extend(std::iter::repeat_n(92, count));
            out.push(c);
            slashes = 0;
        }
        out.extend(std::iter::repeat_n(92, 2 * slashes));
        out.push(34);
    }
    out.push(0);
    out
}

pub(super) fn launch_suspended(
    install: &Path,
    data: &Path,
    broker_pipe: &str,
) -> io::Result<SuspendedService> {
    let node = fixed_member(install, Path::new("resources/node/node.exe"))?;
    let script = fixed_member(install, Path::new("resources/agent-service/dist/cli.js"))?;
    let bin = node
        .parent()
        .ok_or_else(|| io::Error::other("Missing bundled Node directory"))?;
    let resources = install.join("resources");
    let mut command = quote(&[
        node.as_os_str(),
        script.as_os_str(),
        "serve".as_ref(),
        "--dataDir".as_ref(),
        data.as_os_str(),
    ]);
    let env = environment(bin, broker_pipe)?;
    let output = inheritable(&super::service_log::rotate(data)?)?;
    let input = inheritable(&File::open("NUL")?)?;
    let handles = [handle(&input), handle(&output)];
    // SAFETY: All attributes, command/environment buffers, and listed handles live through
    // CreateProcessW. JOB_LIST attaches the process atomically before its first instruction.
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
        let attrs = Attributes::new(2)?;
        let jobs = [handle(&job)];
        for (attr, values) in [
            (PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles.as_slice()),
            (PROC_THREAD_ATTRIBUTE_JOB_LIST, jobs.as_slice()),
        ] {
            UpdateProcThreadAttribute(
                attrs.list,
                0,
                attr as usize,
                Some(values.as_ptr().cast()),
                size_of_val(values),
                None,
                None,
            )?;
        }
        let startup = STARTUPINFOEXW {
            StartupInfo: STARTUPINFOW {
                cb: size_of::<STARTUPINFOEXW>() as u32,
                dwFlags: STARTF_USESTDHANDLES,
                hStdInput: handles[0],
                hStdOutput: handles[1],
                hStdError: handles[1],
                ..Default::default()
            },
            lpAttributeList: attrs.list,
        };
        let mut pi = PROCESS_INFORMATION::default();
        CreateProcessW(
            &HSTRING::from(node.as_os_str()),
            Some(PWSTR(command.as_mut_ptr())),
            None,
            None,
            true,
            EXTENDED_STARTUPINFO_PRESENT
                | CREATE_NO_WINDOW
                | CREATE_UNICODE_ENVIRONMENT
                | CREATE_SUSPENDED,
            Some(env.as_ptr().cast()),
            &HSTRING::from(resources.as_os_str()),
            &startup.StartupInfo,
            &mut pi,
        )?;
        let child = SuspendedService {
            process: Process {
                handle: own(pi.hProcess),
                job: Some(job),
                pid: pi.dwProcessId,
            },
            thread: own(pi.hThread),
        };
        if !child.process.alive() || child.process.image()? != node {
            return Err(io::Error::other(
                "Bundled service process identity check failed",
            ));
        }
        Ok(child)
    }
}

#[cfg(test)]
mod tests;
