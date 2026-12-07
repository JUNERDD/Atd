use std::{
    collections::BTreeMap,
    ffi::{OsStr, OsString, c_void},
    io,
    mem::size_of,
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, OwnedHandle},
    },
    path::Path,
    ptr,
};

use windows_sys::Win32::{
    Foundation::{ERROR_INSUFFICIENT_BUFFER, HANDLE},
    Security::SECURITY_CAPABILITIES,
    System::Threading::{
        CREATE_NO_WINDOW, CREATE_UNICODE_ENVIRONMENT, CreateProcessW,
        DeleteProcThreadAttributeList, EXTENDED_STARTUPINFO_PRESENT, GetExitCodeProcess,
        InitializeProcThreadAttributeList, LPPROC_THREAD_ATTRIBUTE_LIST,
        PROC_THREAD_ATTRIBUTE_HANDLE_LIST, PROC_THREAD_ATTRIBUTE_JOB_LIST,
        PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, PROCESS_CREATION_FLAGS, PROCESS_INFORMATION,
        ResumeThread, STARTF_USESTDHANDLES, STARTUPINFOEXW, TerminateProcess,
        UpdateProcThreadAttribute,
    },
};

use crate::{
    native::{check, owned, wide},
    stdio::Stdio,
};

pub(crate) struct Child {
    pub process: OwnedHandle,
    thread: OwnedHandle,
    pub pid: u32,
}

impl Child {
    pub(crate) fn resume(&self) -> io::Result<()> {
        // SAFETY: The thread was returned by CreateProcessW(CREATE_SUSPENDED).
        match unsafe { ResumeThread(self.thread.as_raw_handle()) } {
            1 => Ok(()),
            u32::MAX => Err(io::Error::last_os_error()),
            _ => Err(io::Error::other(
                "target thread did not have the expected suspend count",
            )),
        }
    }

    pub(crate) fn terminate(&self) {
        // SAFETY: process is an owned handle to a process created by this helper.
        unsafe { TerminateProcess(self.process.as_raw_handle(), 70) };
    }
}

pub(crate) fn exit_code(process: &OwnedHandle) -> io::Result<u32> {
    let mut code = 0;
    // SAFETY: process is open and code is a valid writable output slot.
    check(unsafe { GetExitCodeProcess(process.as_raw_handle(), &mut code) })?;
    Ok(code)
}

struct Attributes {
    backing: Vec<usize>,
}

impl Attributes {
    fn new(count: u32) -> io::Result<Self> {
        let mut len = 0;
        // SAFETY: A NULL list intentionally queries the required buffer size.
        unsafe { InitializeProcThreadAttributeList(ptr::null_mut(), count, 0, &mut len) };
        let error = io::Error::last_os_error();
        if error.raw_os_error() != Some(ERROR_INSUFFICIENT_BUFFER as i32) || len == 0 {
            return Err(error);
        }
        let mut backing = vec![0; len.div_ceil(size_of::<usize>())];
        // SAFETY: backing is suitably aligned and contains at least len writable bytes.
        check(unsafe {
            InitializeProcThreadAttributeList(backing.as_mut_ptr().cast(), count, 0, &mut len)
        })?;
        Ok(Self { backing })
    }

    fn raw(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        self.backing.as_mut_ptr().cast()
    }

    // SAFETY: Each value's length/layout must match its attribute and its backing must stay alive.
    unsafe fn add(&mut self, key: u32, bytes: *const c_void, len: usize) -> io::Result<()> {
        // SAFETY: Guaranteed by this function's contract.
        check(unsafe {
            UpdateProcThreadAttribute(
                self.raw(),
                0,
                key as usize,
                bytes,
                len,
                ptr::null_mut(),
                ptr::null(),
            )
        })
    }
}

impl Drop for Attributes {
    fn drop(&mut self) {
        // SAFETY: The list was initialized by new() and is valid until the backing vector is freed.
        unsafe { DeleteProcThreadAttributeList(self.raw()) };
    }
}

pub(crate) struct Startup<'a> {
    pub stdio: &'a Stdio,
    pub cwd: Option<&'a Path>,
    pub env: Option<&'a BTreeMap<String, String>>,
    pub job: Option<&'a OwnedHandle>,
    pub capabilities: Option<&'a SECURITY_CAPABILITIES>,
    pub extra_handles: &'a [OwnedHandle],
    pub flags: PROCESS_CREATION_FLAGS,
}

pub(crate) fn create(argv: &[OsString], options: Startup<'_>) -> io::Result<Child> {
    let Startup {
        stdio,
        cwd,
        env,
        job,
        capabilities,
        extra_handles,
        flags,
    } = options;
    let handles = stdio
        .allowlist()
        .chain(extra_handles.iter().map(AsRawHandle::as_raw_handle))
        .collect::<Vec<_>>();
    let jobs = [job.map_or(ptr::null_mut(), AsRawHandle::as_raw_handle)];
    let count = u32::from(!handles.is_empty())
        + u32::from(job.is_some())
        + u32::from(capabilities.is_some());
    let mut attributes = Attributes::new(count)?;
    // SAFETY: Each payload has the documented layout and all remain live through CreateProcessW.
    unsafe {
        if !handles.is_empty() {
            attributes.add(
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                handles.as_ptr().cast(),
                size_of::<HANDLE>() * handles.len(),
            )?;
        }
        if job.is_some() {
            attributes.add(
                PROC_THREAD_ATTRIBUTE_JOB_LIST,
                jobs.as_ptr().cast(),
                size_of_val(&jobs),
            )?;
        }
        if let Some(capabilities) = capabilities {
            attributes.add(
                PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
                ptr::from_ref(capabilities).cast(),
                size_of_val(capabilities),
            )?;
        }
    }
    let mut crt = stdio.crt_block();
    let mut startup = STARTUPINFOEXW {
        lpAttributeList: attributes.raw(),
        ..Default::default()
    };
    startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = stdio.raw(0);
    startup.StartupInfo.hStdOutput = stdio.raw(1);
    startup.StartupInfo.hStdError = stdio.raw(2);
    startup.StartupInfo.cbReserved2 = crt.len() as u16;
    startup.StartupInfo.lpReserved2 = crt.as_mut_ptr();

    let executable = wide(&argv[0]);
    let mut command = command_line(argv)?;
    let environment = env.map(environment);
    let cwd = cwd.map(wide);
    let mut result = PROCESS_INFORMATION::default();
    // SAFETY: Every input and output pointer is valid through the call. The only inheritable
    // handles accessible to the child are fresh duplicates in PROC_THREAD_ATTRIBUTE_HANDLE_LIST.
    check(unsafe {
        CreateProcessW(
            executable.as_ptr(),
            command.as_mut_ptr(),
            ptr::null(),
            ptr::null(),
            i32::from(!handles.is_empty()),
            flags | EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW,
            environment
                .as_ref()
                .map_or(ptr::null(), |block| block.as_ptr().cast()),
            cwd.as_ref().map_or(ptr::null(), |value| value.as_ptr()),
            &startup.StartupInfo,
            &mut result,
        )
    })?;
    Ok(Child {
        process: owned(result.hProcess)?,
        thread: owned(result.hThread)?,
        pid: result.dwProcessId,
    })
}

fn command_line(argv: &[OsString]) -> io::Result<Vec<u16>> {
    let mut command = Vec::new();
    for (index, arg) in argv.iter().enumerate() {
        if index > 0 {
            command.push(b' ' as u16);
        }
        quote(arg, &mut command);
    }
    command.push(0);
    if command.len() > 32_767 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "sandbox command line exceeds Win32 limit",
        ));
    }
    Ok(command)
}

fn quote(arg: &OsStr, command: &mut Vec<u16>) {
    const QUOTE: u16 = b'"' as u16;
    const SLASH: u16 = b'\\' as u16;
    command.push(QUOTE);
    let mut slashes = 0;
    for unit in arg.encode_wide() {
        if unit == SLASH {
            slashes += 1;
            continue;
        }
        let escaped = if unit == QUOTE {
            slashes * 2 + 1
        } else {
            slashes
        };
        command.extend(std::iter::repeat_n(SLASH, escaped));
        command.push(unit);
        slashes = 0;
    }
    command.extend(std::iter::repeat_n(SLASH, slashes * 2));
    command.push(QUOTE);
}

fn environment(env: &BTreeMap<String, String>) -> Vec<u16> {
    // Win32 requires a Unicode environment sorted by case-insensitive name.
    let mut pairs = env.iter().collect::<Vec<_>>();
    pairs.sort_unstable_by_key(|(name, _)| name.to_ascii_uppercase());
    let mut block = Vec::new();
    for (name, value) in pairs {
        block.extend(wide(format!("{name}={value}")));
    }
    block.push(0);
    block
}
