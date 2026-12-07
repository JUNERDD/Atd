use super::super::chrome;
use super::Grant;
use std::{
    ffi::OsStr,
    fs::OpenOptions,
    io,
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    sync::Arc,
};
use windows::{
    Win32::{
        Foundation::*,
        System::{JobObjects::*, SystemInformation::GetSystemTimePreciseAsFileTime, Threading::*},
    },
    core::{HSTRING, PWSTR},
};

fn h(v: &impl AsRawHandle) -> HANDLE {
    HANDLE(v.as_raw_handle())
}
fn own(v: HANDLE) -> OwnedHandle {
    // SAFETY: Win32 transferred this handle, and no other owner closes it.
    unsafe { OwnedHandle::from_raw_handle(v.0) }
}
struct Attributes {
    list: LPPROC_THREAD_ATTRIBUTE_LIST,
    _mem: Vec<usize>,
}
impl Attributes {
    fn new() -> io::Result<Self> {
        let mut n = 0;
        // SAFETY: first call sizes the list, the second uses aligned storage of at least that size.
        unsafe {
            let _ = InitializeProcThreadAttributeList(None, 2, None, &mut n);
            let mut mem = vec![0usize; n.div_ceil(size_of::<usize>())];
            let list = LPPROC_THREAD_ATTRIBUTE_LIST(mem.as_mut_ptr().cast());
            InitializeProcThreadAttributeList(Some(list), 2, None, &mut n)?;
            Ok(Self { list, _mem: mem })
        }
    }
}
impl Drop for Attributes {
    fn drop(&mut self) {
        // SAFETY: exactly one initialized list, on its original allocation.
        unsafe { DeleteProcThreadAttributeList(self.list) }
    }
}
fn inherit(v: &impl AsRawHandle, access: u32) -> io::Result<OwnedHandle> {
    let mut result = HANDLE::default();
    // SAFETY: only the specific duplicated pipe or NUL handle is made inheritable.
    unsafe {
        DuplicateHandle(
            GetCurrentProcess(),
            h(v),
            GetCurrentProcess(),
            &mut result,
            access,
            true,
            if access == 0 {
                DUPLICATE_SAME_ACCESS
            } else {
                DUPLICATE_HANDLE_OPTIONS(0)
            },
        )?
    }
    Ok(own(result))
}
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
    process: Arc<OwnedHandle>,
    job: OwnedHandle,
    revoked: Option<Arc<Revocation>>,
}
impl Child {
    pub fn spawn(
        generation: u64,
        grant: Option<Grant<'_>>,
    ) -> io::Result<(Self, io::PipeWriter, io::PipeReader)> {
        let (path, _pin) =
            chrome::pinned_sibling("atd-computer-driver.exe").map_err(io::Error::other)?;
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
        let mut cmd: Vec<_> = OsStr::new("\"")
            .encode_wide()
            .chain(path.as_os_str().encode_wide())
            .chain([34, 0])
            .collect();
        // SAFETY: pointers to job/handles/attribute list/environment outlive creation. The job
        // and inheritance lists take effect atomically before any child code can run.
        unsafe {
            let job = own(CreateJobObjectW(None, None)?);
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags =
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
            limits.BasicLimitInformation.ActiveProcessLimit = 1;
            SetInformationJobObject(
                h(&job),
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of_val(&limits) as u32,
            )?;
            let attrs = Attributes::new()?;
            let jobs = [h(&job)];
            for (key, values) in [
                (PROC_THREAD_ATTRIBUTE_JOB_LIST, jobs.as_slice()),
                (PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles.as_slice()),
            ] {
                UpdateProcThreadAttribute(
                    attrs.list,
                    0,
                    key as usize,
                    Some(values.as_ptr().cast()),
                    size_of_val(values),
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
            let mut pi = PROCESS_INFORMATION::default();
            CreateProcessW(
                &HSTRING::from(path.as_os_str()),
                Some(PWSTR(cmd.as_mut_ptr())),
                None,
                None,
                true,
                EXTENDED_STARTUPINFO_PRESENT
                    | CREATE_UNICODE_ENVIRONMENT
                    | CREATE_NO_WINDOW
                    | CREATE_SUSPENDED,
                Some(env.as_ptr().cast()),
                &HSTRING::from(path.parent().unwrap().as_os_str()),
                &start.StartupInfo,
                &mut pi,
            )?;
            let child = Self {
                process: Arc::new(own(pi.hProcess)),
                job,
                revoked,
            };
            let thread = own(pi.hThread);
            chrome::verify_launched(pi.dwProcessId, &path).map_err(io::Error::other)?;
            if ResumeThread(h(&thread)) != 1 {
                return Err(io::Error::other("Driver did not resume"));
            }
            Ok((child, input, output))
        }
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
        let guard = child.preview_guard().unwrap();
        assert!(guard());
        exit(&mut worker);
        assert!(!guard());
        assert!(child.preview_guard().is_none());
    }

    #[test]
    fn preview_rejects_revocation_with_the_original_driver_still_open() {
        let (child, mut worker) = fixture();
        let guard = child.preview_guard().unwrap();
        assert!(guard());
        child.revoke();
        let revoked = !guard() && worker.try_wait().unwrap().is_none();
        exit(&mut worker);
        assert!(revoked);
    }
}
