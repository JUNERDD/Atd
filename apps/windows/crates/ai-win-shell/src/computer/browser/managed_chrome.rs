use super::super::{
    engines::BrowserPublisherTrust,
    process::{Launch, command_line, handle, resume_thread, spawn_suspended, system_environment},
};
use super::{
    paths::{fixed_file, fixed_root, same_path},
    scope::valid_id,
};
use ai_win_chrome_host::identity::{BrowserIdentity, verified_browser};
use std::{
    ffi::{OsStr, OsString},
    fs::{self, File, OpenOptions},
    io,
    os::windows::{ffi::OsStringExt, fs::OpenOptionsExt, io::OwnedHandle},
    path::{Path, PathBuf},
    sync::Arc,
};
use url::Url;
use windows::{
    Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SHARING_VIOLATION, WAIT_TIMEOUT},
        System::{Com::CoCreateGuid, JobObjects::TerminateJobObject, Threading::*},
    },
    core::PWSTR,
};

pub(super) struct Browser {
    pub id: String,
    pub pid: u32,
    publisher: BrowserIdentity,
    trust: Arc<dyn BrowserPublisherTrust>,
    start: u64,
    image: PathBuf,
    process: OwnedHandle,
    _job: OwnedHandle,
    _profile: File,
    _image: File,
}

pub(super) fn new_id() -> Result<String, String> {
    // SAFETY: CoCreateGuid has no caller-owned pointers and does not require COM initialization.
    let guid =
        unsafe { CoCreateGuid() }.map_err(|_| "Windows could not generate a profile identity")?;
    Ok(format!("w-{:032x}", guid.to_u128()))
}

pub(super) fn profile(data: &Path, id: &str, create: bool) -> Result<(PathBuf, File), String> {
    if !valid_id(id) {
        return Err("The managed browser profile identity is invalid".into());
    }
    let (root, mut held) =
        fixed_root(data).map_err(|_| "The managed browser data is unavailable")?;
    let mut path = root;
    for component in ["computer", "profiles", id] {
        path.push(component);
        if create {
            match fs::create_dir(&path) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists && component != id => {}
                Err(error) => {
                    return Err(format!(
                        "Could not create the managed profile directory ({error})"
                    ));
                }
            }
        }
        let (actual, owned) =
            fixed_root(&path).map_err(|_| "The managed browser profile is unavailable")?;
        if !same_path(&path, &actual) {
            return Err("The managed browser profile path is redirected".into());
        }
        held = owned;
    }
    Ok((path, held))
}

fn browser_image() -> Option<(PathBuf, File, BrowserIdentity)> {
    let locations = ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"];
    let browsers = [
        "Google/Chrome/Application/chrome.exe",
        "Microsoft/Edge/Application/msedge.exe",
    ];
    for browser in browsers {
        for base in locations {
            let Some(path) = std::env::var_os(base).map(PathBuf::from) else {
                continue;
            };
            let Ok((root, _pin)) = fixed_root(&path) else {
                continue;
            };
            let path = root.join(browser);
            let Ok(file) = fixed_file(&path) else {
                continue;
            };
            if let Ok(identity) = verified_browser(&file, &path) {
                return Some((path, file, identity));
            }
        }
    }
    None
}

pub(super) fn browser_installed() -> bool {
    browser_image().is_some()
}

/// The lock file is not an identity. Any existing owner we did not launch and retain is busy.
pub(super) fn lock_held(profile: &Path) -> io::Result<bool> {
    for name in ["lockfile", "SingletonLock"] {
        match OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(profile.join(name))
        {
            Ok(_) => {}
            Err(error) if error.raw_os_error() == Some(ERROR_SHARING_VIOLATION.0 as i32) => {
                return Ok(true);
            }
            Err(error) if error.raw_os_error() == Some(ERROR_FILE_NOT_FOUND.0 as i32) => {}
            Err(error) => return Err(error),
        }
    }
    Ok(false)
}

impl Browser {
    /// The only launch path: a native user confirmation approved this URL and isolated profile.
    pub(super) fn launch(
        profile: PathBuf,
        pinned: File,
        id: String,
        url: &Url,
        trust: Arc<dyn BrowserPublisherTrust>,
        stopped: &dyn Fn() -> bool,
    ) -> Result<Self, String> {
        if stopped() {
            return Err("The managed browser approval expired".into());
        }
        let (image, file, identity) =
            browser_image().ok_or("A supported signed browser is unavailable")?;
        if lock_held(&profile).map_err(|_| "The managed browser profile lock cannot be verified")? {
            return Err("The managed browser profile is already in use".into());
        }
        match fs::remove_file(profile.join("DevToolsActivePort")) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err("The old managed browser endpoint could not be cleared".into()),
        }
        trust
            .pin_browser_publisher(&identity)
            .map_err(|_| "The signed browser publisher changed")?;
        let mut user_dir = OsString::from("--user-data-dir=");
        user_dir.push(profile.as_os_str());
        let mut options = command_line(&[
            image.as_os_str(),
            &user_dir,
            OsStr::new("--remote-debugging-port=0"),
            OsStr::new("--remote-debugging-address=127.0.0.1"),
            OsStr::new("--disable-background-mode"),
            OsStr::new("--disable-extensions"),
            OsStr::new("--disable-sync"),
            OsStr::new("--no-first-run"),
            OsStr::new("--new-window"),
            OsStr::new(url.as_str()),
        ]);
        let working_dir = image
            .parent()
            .ok_or("The browser install path is invalid")?;
        let environment = system_environment();
        if stopped() {
            return Err("The managed browser approval expired".into());
        }
        let launched = spawn_suspended(Launch {
            executable: &image,
            command_line: &mut options,
            environment: &environment,
            working_dir,
            active_process_limit: None,
            no_window: false,
            stdio: None,
            inherited_handles: &[],
        })
        .map_err(|_| "The managed browser could not start")?;
        let start = creation_time(&launched.process)
            .map_err(|_| "The managed browser start could not be verified")?;
        let result = Self {
            id,
            pid: launched.pid,
            publisher: identity,
            trust,
            start,
            image,
            process: launched.process,
            _job: launched.job,
            _profile: pinned,
            _image: file,
        };
        if stopped() || !result.live() {
            return Err("The launched browser image does not match its signed executable".into());
        }
        resume_thread(&launched.thread)
            .map_err(|_| "The managed browser thread could not start")?;
        Ok(result)
    }

    pub(super) fn live(&self) -> bool {
        // SAFETY: Nonblocking wait on the held process handle, never a fresh PID lookup.
        (unsafe { WaitForSingleObject(handle(&self.process), 0) }) == WAIT_TIMEOUT
            && self.trust.publisher_current(&self.publisher)
            && creation_time(&self.process).ok() == Some(self.start)
            && image_path(&self.process).is_ok_and(|path| same_path(&path, &self.image))
    }

    pub(super) fn generation(&self) -> u64 {
        self.start
    }
}

impl Drop for Browser {
    fn drop(&mut self) {
        // SAFETY: Atd owns this exact process and job. Closing the job remains a fallback.
        unsafe {
            let _ = TerminateJobObject(handle(&self._job), 1);
            let _ = WaitForSingleObject(handle(&self.process), 1000);
        }
    }
}

pub(super) fn creation_time(process: &OwnedHandle) -> io::Result<u64> {
    ai_win_platform::identity::creation_time(handle(process))
}

pub(super) fn image_path(process: &OwnedHandle) -> io::Result<PathBuf> {
    let mut path = vec![0u16; 32768];
    let mut length = path.len() as u32;
    // SAFETY: The held process, real Win32 image buffer and size pointer are valid.
    unsafe {
        QueryFullProcessImageNameW(
            handle(process),
            PROCESS_NAME_WIN32,
            PWSTR(path.as_mut_ptr()),
            &mut length,
        )?
    };
    let path = PathBuf::from(OsString::from_wide(&path[..length as usize]));
    super::paths::final_path(&fixed_file(&path)?)
}
