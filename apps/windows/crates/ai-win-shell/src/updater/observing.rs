// Hold the actual SDK process through its completion. Waiting for its PID again could
// observe a different process after Windows reuses the ID.
use crate::lifecycle::process::{Attributes, handle, inheritable, own, quote};
use atd_install::{authenticode, member::Member, physical};

use std::{
    fs::File,
    io::{self, Write},
    os::windows::io::OwnedHandle,
    path::PathBuf,
};
use windows::Win32::System::JobObjects::*;
use windows::{
    Win32::System::Threading::*,
    core::{HSTRING, PWSTR},
};

pub(super) struct Observer {
    image: PathBuf,
    output: File,
    _image: File,
    _parents: Vec<File>,
    // Release file and ancestor handles before TempDir removes an unlaunched attempt.
    dir: tempfile::TempDir,
}
impl Observer {
    pub fn prepare(package: &File, leaf: &str) -> Result<Self, String> {
        let temp = std::env::temp_dir()
            .canonicalize()
            .map_err(|e| e.to_string())?;
        let _anchors = physical::directories(&temp)?;
        let dir = tempfile::Builder::new()
            .prefix("Atd-update-result-")
            .tempdir_in(temp)
            .map_err(|e| e.to_string())?;
        let parents = physical::directories(dir.path())?;
        let image = dir.path().join("atd-install-integration.exe");
        let mut zip = zip::ZipArchive::new(package).map_err(|e| e.to_string())?;
        let name = zip
            .file_names()
            .find(|name| {
                name.strip_prefix("lib/")
                    .and_then(|s| s.split_once('/'))
                    .is_some_and(|(_, p)| p == "atd-install-integration.exe")
            })
            .ok_or("Missing target release observer.")?
            .to_owned();
        let mut copy = File::create_new(&image).map_err(|e| e.to_string())?;
        let source = Member::extract(
            &mut zip.by_name(&name).map_err(|e| e.to_string())?,
            &mut copy,
        )
        .map_err(|e| e.to_string())?;
        copy.flush().map_err(|e| e.to_string())?;
        drop(copy);
        let mut held = authenticode::hold(&image)?;
        physical::identity(&image, &held, false)?;
        source.verify(&mut held).map_err(|e| e.to_string())?;
        authenticode::product_online(&image, &held, leaf)?;
        let output = atd_install::result_file::create(dir.path()).map_err(|e| e.to_string())?;
        Ok(Self {
            dir,
            image,
            output,
            _image: held,
            _parents: parents,
        })
    }
    pub fn start(&self, version: &str, sdk: &OwnedHandle, job: &OwnedHandle) -> io::Result<()> {
        // stdin holds the SDK process, stderr the kill-on-close job, stdout the one-off result.
        // SAFETY: This unnamed event belongs only to the parent and its signed observer.
        let ready = own(unsafe { CreateEventW(None, true, false, None) }?);
        let inherited = [
            inheritable(sdk)?,
            inheritable(job)?,
            inheritable(&self.output)?,
            inheritable(&ready)?,
        ];
        let handles = inherited.each_ref().map(handle);
        let attr = Attributes::new(1)?;
        let ready_value = (handles[3].0 as usize).to_string();
        let mut args = quote(&[
            self.image.as_os_str(),
            "--record-update-result".as_ref(),
            version.as_ref(),
            ready_value.as_ref(),
        ]);
        // SAFETY: All three standard handles are included in the explicit allowlist. No other
        // concurrently inheritable file or broker endpoint can enter the observer.
        unsafe {
            UpdateProcThreadAttribute(
                attr.list,
                0,
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                Some(handles.as_ptr().cast()),
                size_of_val(&handles),
                None,
                None,
            )?;
            let startup = STARTUPINFOEXW {
                StartupInfo: STARTUPINFOW {
                    cb: size_of::<STARTUPINFOEXW>() as u32,
                    dwFlags: STARTF_USESTDHANDLES,
                    hStdInput: handles[0],
                    hStdError: handles[1],
                    hStdOutput: handles[2],
                    ..Default::default()
                },
                lpAttributeList: attr.list,
            };
            let mut child = PROCESS_INFORMATION::default();
            CreateProcessW(
                &HSTRING::from(self.image.as_os_str()),
                Some(PWSTR(args.as_mut_ptr())),
                None,
                None,
                true,
                EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW,
                None,
                &HSTRING::from(self.dir.path().as_os_str()),
                &startup.StartupInfo,
                &mut child,
            )?;
            drop(own(child.hThread));
            let child = own(child.hProcess);
            if WaitForMultipleObjects(&[handle(&ready), handle(&child)], false, 30_000)
                != windows::Win32::Foundation::WAIT_OBJECT_0
            {
                let _ = TerminateProcess(handle(&child), 1);
                let _ = WaitForSingleObject(handle(&child), 5_000);
                return Err(io::Error::other(
                    "The signed observer did not confirm its SDK handle and result file.",
                ));
            }
        }
        Ok(())
    }
    pub fn finish(self) -> PathBuf {
        self.dir.keep().join("result.json")
    }
}

pub(super) fn rollback_job() -> io::Result<OwnedHandle> {
    // SAFETY: The new job is anonymous and closed via RAII on every return path.
    unsafe {
        let job = own(CreateJobObjectW(None, None)?);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            handle(&job),
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of_val(&limits) as u32,
        )?;
        Ok(job)
    }
}
