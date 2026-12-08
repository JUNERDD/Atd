use super::super::process::{
    Launch, command_line, handle as h, inherit, own, pinned_sibling, resume_thread,
    spawn_suspended, verify_launched,
};
use super::Grant;
use std::{fs::OpenOptions, io, os::windows::io::OwnedHandle, sync::Arc};
use windows::Win32::{
    Foundation::*,
    System::{JobObjects::*, SystemInformation::GetSystemTimePreciseAsFileTime, Threading::*},
    UI::WindowsAndMessaging::AllowSetForegroundWindow,
};
struct Revocation {
    event: OwnedHandle,
    until: u64,
}

impl Revocation {
    fn active(&self) -> bool {
        // SAFETY: the original manual-reset event remains owned and the clock has no inputs.
        unsafe {
            let now = GetSystemTimePreciseAsFileTime();
            let now = (u64::from(now.dwHighDateTime) << 32) | u64::from(now.dwLowDateTime);
            now < self.until && WaitForSingleObject(h(&self.event), 0) == WAIT_TIMEOUT
        }
    }
}

pub(super) struct Child {
    pid: u32,
    process: Arc<OwnedHandle>,
    job: OwnedHandle,
    revoked: Option<Arc<Revocation>>,
}
impl Child {
    pub fn spawn(
        generation: u64,
        grant: Option<Grant<'_>>,
    ) -> io::Result<(Self, io::PipeWriter, io::PipeReader)> {
        let (path, _pin) = pinned_sibling("atd-computer-driver.exe").map_err(io::Error::other)?;
        let mut vars = std::collections::BTreeMap::new();
        vars.insert("AI_COMPUTER_DRIVER_GENERATION", generation.to_string());
        let mut revoked = None;
        let mut notification = None;
        if let Some(grant) = grant {
            // SAFETY: An unnamed manual-reset event starts unsignalled. Only the private
            // helper inherits a signal-only handle; signalling can only revoke a grant.
            let event = own(unsafe { CreateEventW(None, true, false, None)? });
            let signal = inherit(&event, EVENT_MODIFY_STATE.0)?;
            vars.insert(
                "AI_COMPUTER_DRIVER_REVOKED_EVENT",
                h(&signal).0.addr().to_string(),
            );
            revoked = Some(Arc::new(Revocation {
                event,
                until: grant.expires_filetime,
            }));
            notification = Some(signal);
            let t = &grant.window.target;
            let marker = grant
                .window
                .property()
                .filter(|_| grant.window.current())
                .ok_or(io::Error::other("The selected window changed."))?;
            vars.insert("AI_COMPUTER_DRIVER_WINDOW_PROPERTY", marker.to_owned());
            vars.insert(
                "AI_COMPUTER_DRIVER_TARGET_CREATED_FILETIME",
                grant.window.start.to_string(),
            );
            vars.insert(
                "AI_COMPUTER_DRIVER_EXPIRES_FILETIME",
                grant.expires_filetime.to_string(),
            );
            vars.insert("AI_COMPUTER_DRIVER_TARGET_PID", t.pid.to_string());
            vars.insert("AI_COMPUTER_DRIVER_TARGET_HWND", t.window_id.to_string());
            vars.insert(
                "AI_COMPUTER_DRIVER_FOREGROUND_ALLOWED",
                u8::from(grant.foreground).to_string(),
            );
        }
        if let Ok(system) = std::env::var("SystemRoot") {
            vars.insert("SystemRoot", system);
        }
        let env: Vec<_> = vars
            .into_iter()
            .flat_map(|(k, v)| {
                format!("{k}={v}")
                    .encode_utf16()
                    .chain([0])
                    .collect::<Vec<_>>()
            })
            .chain([0])
            .collect();
        let (read, input) = io::pipe()?;
        let (output, write) = io::pipe()?;
        let stderr = OpenOptions::new().write(true).open("NUL")?;
        let mut inherited = vec![
            inherit(&read, 0)?,
            inherit(&write, 0)?,
            inherit(&stderr, 0)?,
        ];
        inherited.extend(notification);
        let handles = inherited.iter().map(h).collect::<Vec<_>>();
        let mut cmd = command_line(&[path.as_os_str()]);
        let working_dir = path
            .parent()
            .ok_or_else(|| io::Error::other("Missing driver directory"))?;
        let launched = spawn_suspended(Launch {
            executable: &path,
            command_line: &mut cmd,
            environment: &env,
            working_dir,
            active_process_limit: Some(1),
            no_window: true,
            stdio: Some([handles[0], handles[1], handles[2]]),
            inherited_handles: &handles,
        })?;
        let child = Self {
            pid: launched.pid,
            process: Arc::new(launched.process),
            job: launched.job,
            revoked,
        };
        verify_launched(launched.pid, &path).map_err(io::Error::other)?;
        resume_thread(&launched.thread).map_err(|_| io::Error::other("Driver did not resume"))?;
        Ok((child, input, output))
    }
    pub fn preview_guard(&self) -> Option<Arc<dyn Fn() -> bool + Send + Sync>> {
        // Retain only the waitable kernel objects. The private Job remains owned by Child.
        let process = self.process.clone();
        let revoke = self.revoked.clone()?;
        let guard = move || {
            // SAFETY: the synchronizable handle is for the original driver child.
            (unsafe { WaitForSingleObject(h(&*process), 0) } == WAIT_TIMEOUT) && revoke.active()
        };
        guard().then(|| Arc::new(guard) as Arc<dyn Fn() -> bool + Send + Sync>)
    }

    pub fn revoke(&self) {
        if let Some(grant) = &self.revoked {
            // SAFETY: signalling the private manual-reset event only revokes this grant.
            let _ = unsafe { SetEvent(h(&grant.event)) };
        }
    }

    pub fn allow_foreground(&self) -> bool {
        if self.exited(0) || !self.granted() {
            return false;
        }
        // SAFETY: Grants foreground activation permission only to this still-live, verified
        // driver child owned by this private Job.
        unsafe { AllowSetForegroundWindow(self.pid) }.is_ok()
    }

    pub fn granted(&self) -> bool {
        self.revoked.as_deref().is_none_or(Revocation::active)
    }
    pub fn exited(&self, ms: u32) -> bool {
        // SAFETY: the original process handle is retained.
        unsafe { WaitForSingleObject(h(&*self.process), ms) == WAIT_OBJECT_0 }
    }
}
impl Drop for Child {
    fn drop(&mut self) {
        // SAFETY: our private Job contains only this driver. Wait confirms stop before any device lease drops.
        unsafe {
            if !self.exited(0) {
                let _ = TerminateJobObject(h(&self.job), 1);
                WaitForSingleObject(h(&*self.process), INFINITE);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::Read,
        process::{Command, Stdio},
        time::{Duration, Instant},
    };

    #[test]
    #[ignore = "launched by preview_observes_original_driver_exit"]
    fn wait_for_preview_fixture_input() {
        if std::env::var_os("ATD_PREVIEW_FIXTURE_CHILD").is_some() {
            assert_eq!(io::stdin().read(&mut [0]).unwrap(), 0);
        }
    }

    fn fixture() -> (Child, std::process::Child) {
        let worker = Command::new(std::env::current_exe().unwrap())
            .args(["--ignored", "wait_for_preview_fixture_input"])
            .env("ATD_PREVIEW_FIXTURE_CHILD", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        // SAFETY: Both handles belong to the fixture or the private child it just created.
        let child = unsafe {
            Child {
                pid: worker.id(),
                process: Arc::new(own(
                    OpenProcess(PROCESS_SYNCHRONIZE, false, worker.id()).unwrap()
                )),
                job: own(CreateJobObjectW(None, None).unwrap()),
                revoked: Some(Arc::new(Revocation {
                    event: own(CreateEventW(None, true, false, None).unwrap()),
                    until: u64::MAX,
                })),
            }
        };
        (child, worker)
    }

    fn exit(worker: &mut std::process::Child) {
        drop(worker.stdin.take());
        let until = Instant::now() + Duration::from_secs(5);
        while worker.try_wait().unwrap().is_none() {
            if Instant::now() >= until {
                worker.kill().unwrap();
                worker.wait().unwrap();
                panic!("controlled preview worker did not exit");
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn preview_observes_original_driver_exit() {
        let (child, mut worker) = fixture();
        assert_eq!(child.pid, worker.id());
        let guard = child.preview_guard().unwrap();
        assert!(guard());
        exit(&mut worker);
        assert!(!guard());
        assert!(child.preview_guard().is_none());
        assert!(!child.allow_foreground());
    }

    #[test]
    fn preview_rejects_revocation_with_the_original_driver_still_open() {
        let (child, mut worker) = fixture();
        let guard = child.preview_guard().unwrap();
        assert!(guard());
        child.revoke();
        let revoked = !guard() && !child.allow_foreground() && worker.try_wait().unwrap().is_none();
        exit(&mut worker);
        assert!(revoked);
    }
}
