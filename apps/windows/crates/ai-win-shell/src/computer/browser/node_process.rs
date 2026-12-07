use super::{
    addon_installs::Install,
    job::{Attributes, command_line, handle, own, owned_job},
    managed_chrome::{creation_time, image_path},
};
use std::{
    ffi::{OsStr, OsString},
    fs::File,
    io::{self, PipeReader, PipeWriter},
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
};
use windows::{
    Win32::{
        Foundation::{DUPLICATE_SAME_ACCESS, DuplicateHandle, HANDLE, WAIT_TIMEOUT},
        System::{JobObjects::TerminateJobObject, Threading::*},
    },
    core::{HSTRING, PWSTR},
};

#[derive(Clone, Copy)]
pub(super) enum Transport<'a> {
    Managed(&'a str),
    Selected(&'a str),
}

pub(super) struct Node {
    process: OwnedHandle,
    job: OwnedHandle,
    started: u64,
    image: PathBuf,
}

impl Node {
    pub(super) fn start(
        install: &Install,
        channel: Transport<'_>,
        scratch: &Path,
        stopped: &dyn Fn() -> bool,
    ) -> io::Result<(Self, PipeWriter, PipeReader)> {
        let (input, write) = io::pipe()?;
        let (read, output) = io::pipe()?;
        let output_error = File::options().write(true).open("NUL")?;
        let input = inherit(input.as_raw_handle())?;
        let output = inherit(output.as_raw_handle())?;
        let output_error = inherit(output_error.as_raw_handle())?;
        let handles = [handle(&input), handle(&output), handle(&output_error)];
        let job = owned_job()?;
        let jobs = [handle(&job)];
        let attrs = Attributes::with_handles(&jobs, &handles)?;
        let mut args = vec![
            install.node.as_os_str().to_owned(),
            "--permission".into(),
            "--no-global-search-paths".into(),
            "--preserve-symlinks".into(),
            "--preserve-symlinks-main".into(),
        ];
        for path in install.payload.files.iter().map(|(path, _)| path) {
            args.push(argument("--allow-fs-read=", path));
        }
        if matches!(channel, Transport::Managed(_)) {
            for flag in ["--allow-fs-read=", "--allow-fs-write="] {
                args.push(argument(flag, &scratch.join("*")));
            }
        }
        args.push(install.worker.as_os_str().to_owned());
        let mut cmdline = command_line(&args.iter().map(OsString::as_os_str).collect::<Vec<_>>());
        let env = environment(channel, scratch);
        let app = HSTRING::from(install.node.as_os_str());
        let cwd = HSTRING::from(
            install
                .worker
                .parent()
                .ok_or_else(|| io::Error::other("Missing worker root"))?
                .as_os_str(),
        );
        let startup = STARTUPINFOEXW {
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
        let mut child = PROCESS_INFORMATION::default();
        if stopped() {
            return Err(io::Error::other("Browser worker activation expired"));
        }
        // SAFETY: The attested executable and all script/dependency handles remain held.
        // The child starts suspended with the explicit stdio handle list and Job already attached.
        unsafe {
            CreateProcessW(
                &app,
                Some(PWSTR(cmdline.as_mut_ptr())),
                None,
                None,
                true,
                EXTENDED_STARTUPINFO_PRESENT
                    | CREATE_UNICODE_ENVIRONMENT
                    | CREATE_NO_WINDOW
                    | CREATE_SUSPENDED,
                Some(env.as_ptr().cast()),
                &cwd,
                &startup.StartupInfo,
                &mut child,
            )?;
        }
        let process = own(child.hProcess);
        let primary = own(child.hThread);
        let started = creation_time(&process)?;
        let node = Self {
            process,
            job,
            started,
            image: install.node.clone(),
        };
        if stopped() || !node.alive() {
            return Err(io::Error::other(
                "Browser worker activation expired or image did not match",
            ));
        }
        // SAFETY: The primary thread belongs to the held process in the sealed child Job.
        if unsafe { ResumeThread(handle(&primary)) } != 1 {
            return Err(io::Error::other("Browser worker could not resume"));
        }
        Ok((node, write, read))
    }

    pub(super) fn pid(&self) -> u32 {
        // SAFETY: This is the process handle returned by CreateProcessW.
        unsafe { GetProcessId(handle(&self.process)) }
    }

    pub(super) fn alive(&self) -> bool {
        // SAFETY: The exact kernel process handle remains held from creation.
        (unsafe { WaitForSingleObject(handle(&self.process), 0) }) == WAIT_TIMEOUT
            && creation_time(&self.process).ok() == Some(self.started)
            && image_path(&self.process).ok().as_ref() == Some(&self.image)
    }

    pub(super) fn stop(&self) {
        // SAFETY: This is the Job this browser worker owns. It never includes other processes.
        unsafe {
            let _ = TerminateJobObject(handle(&self.job), 1);
            let _ = WaitForSingleObject(handle(&self.process), 1000);
        }
    }
}

impl Drop for Node {
    fn drop(&mut self) {
        self.stop();
    }
}

fn inherit(raw: std::os::windows::io::RawHandle) -> io::Result<OwnedHandle> {
    let mut duplicate = HANDLE::default();
    // SAFETY: The original remains open in the caller. The duplicate is listed for inheritance.
    unsafe {
        DuplicateHandle(
            GetCurrentProcess(),
            HANDLE(raw),
            GetCurrentProcess(),
            &mut duplicate,
            0,
            true,
            DUPLICATE_SAME_ACCESS,
        )?;
    }
    Ok(own(duplicate))
}

fn argument(prefix: &str, path: &Path) -> OsString {
    let mut arg = OsString::from(prefix);
    arg.push(path);
    arg
}

fn environment(channel: Transport<'_>, scratch: &Path) -> Vec<u16> {
    let mut block = Vec::new();
    let upload = scratch.join("resources");
    let (socket, mode, uploads) = match channel {
        Transport::Managed(url) => (url, None, Some(upload.as_os_str())),
        Transport::Selected(url) => (url, Some(OsStr::new("windows-selected")), None),
    };
    let root = std::env::var_os("SystemRoot");
    let windir = std::env::var_os("WINDIR");
    for (name, value) in [
        ("ATD_BROWSER_CHANNEL", mode),
        ("ATD_CDP_WS", Some(OsStr::new(socket))),
        ("ATD_UPLOAD_ROOT", uploads),
        ("SYSTEMROOT", root.as_deref()),
        ("TEMP", Some(scratch.as_os_str())),
        ("TMP", Some(scratch.as_os_str())),
        ("WINDIR", windir.as_deref()),
    ] {
        if let Some(value) = value {
            block.extend(name.encode_utf16());
            block.push(61);
            block.extend(value.encode_wide());
            block.push(0);
        }
    }
    block.push(0);
    block
}
