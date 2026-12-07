use super::super::process::{
    Launch, command_line, handle, inherit, resume_thread, spawn_suspended,
};
use super::{
    addon_installs::Install,
    managed_chrome::{creation_time, image_path},
};
use std::{
    ffi::{OsStr, OsString},
    fs::File,
    io::{self, PipeReader, PipeWriter},
    os::windows::{ffi::OsStrExt, io::OwnedHandle},
    path::{Path, PathBuf},
};
use windows::Win32::{
    Foundation::WAIT_TIMEOUT,
    System::{
        JobObjects::TerminateJobObject,
        Threading::{GetProcessId, WaitForSingleObject},
    },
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
        let input = inherit(&input, 0)?;
        let output = inherit(&output, 0)?;
        let output_error = inherit(&output_error, 0)?;
        let handles = [handle(&input), handle(&output), handle(&output_error)];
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
        let working_dir = install
            .worker
            .parent()
            .ok_or_else(|| io::Error::other("Missing worker root"))?;
        if stopped() {
            return Err(io::Error::other("Browser worker activation expired"));
        }
        let launched = spawn_suspended(Launch {
            executable: &install.node,
            command_line: &mut cmdline,
            environment: &env,
            working_dir,
            active_process_limit: None,
            no_window: true,
            stdio: Some(handles),
            inherited_handles: &handles,
        })?;
        let started = creation_time(&launched.process)?;
        let node = Self {
            process: launched.process,
            job: launched.job,
            started,
            image: install.node.clone(),
        };
        if stopped() || !node.alive() {
            return Err(io::Error::other(
                "Browser worker activation expired or image did not match",
            ));
        }
        resume_thread(&launched.thread)
            .map_err(|_| io::Error::other("Browser worker could not resume"))?;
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
