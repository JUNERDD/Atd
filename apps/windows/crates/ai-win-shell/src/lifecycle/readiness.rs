use ai_win_core::diagnostics::readiness::OcrLanguages;
use std::{
    cell::{Cell, RefCell},
    fs::File,
    io::{Read, Seek, SeekFrom},
    os::windows::process::CommandExt,
    process::{Command, Stdio},
    sync::mpsc::{self, Receiver},
    time::{Duration, Instant},
};
use windows::{
    Media::Ocr::OcrEngine,
    Win32::{
        Foundation::{APPMODEL_ERROR_NO_PACKAGE, ERROR_INSUFFICIENT_BUFFER},
        Storage::Packaging::Appx::GetCurrentPackageFullName,
        System::Threading::CREATE_NO_WINDOW,
    },
};

pub struct Readiness {
    current: Cell<OcrLanguages>,
    probe: RefCell<Option<Receiver<OcrLanguages>>>,
    next: Cell<Instant>,
}

impl Readiness {
    pub fn new() -> Self {
        Self {
            current: Cell::new(OcrLanguages::PackageIdentityUnknown),
            probe: RefCell::new(None),
            next: Cell::new(Instant::now()),
        }
    }

    pub fn tick(&self) {
        let mut probe = self.probe.borrow_mut();
        if let Some(worker) = probe.as_ref() {
            match worker.try_recv() {
                Ok(observed) => self.current.set(observed),
                Err(mpsc::TryRecvError::Disconnected) => {
                    self.current.set(OcrLanguages::ProbeFailed)
                }
                Err(mpsc::TryRecvError::Empty) => return,
            }
            probe.take();
        }
        if self.next.get() > Instant::now() {
            return;
        }
        self.next.set(Instant::now() + Duration::from_secs(30));
        let outcome = shell_ocr();
        if let OcrLanguages::RecognizerCount(shell) = outcome {
            let (tx, rx) = mpsc::sync_channel(1);
            if std::thread::Builder::new()
                .name("windows-ocr-readiness".into())
                .spawn(move || {
                    let _ = tx.send(helper_ocr().map_or_else(
                        |error| error,
                        |helper| OcrLanguages::RecognizerCount(shell.min(helper)),
                    ));
                })
                .is_ok()
            {
                *probe = Some(rx);
                return;
            }
            self.current.set(OcrLanguages::ProbeFailed);
            return;
        }
        self.current.set(outcome);
    }

    pub fn ocr(&self) -> OcrLanguages {
        self.current.get()
    }
}

fn shell_ocr() -> OcrLanguages {
    let mut count = 0;
    // SAFETY: The initial query measures the current process's package name.
    match unsafe { GetCurrentPackageFullName(&mut count, None) } {
        APPMODEL_ERROR_NO_PACKAGE => return OcrLanguages::PackageIdentityMissing,
        ERROR_INSUFFICIENT_BUFFER if count > 1 => {}
        _ => return OcrLanguages::PackageIdentityUnknown,
    }
    OcrEngine::AvailableRecognizerLanguages()
        .and_then(|langs| langs.Size())
        .map_or(OcrLanguages::ProbeFailed, OcrLanguages::RecognizerCount)
}

fn helper_ocr() -> Result<u32, OcrLanguages> {
    let failed = OcrLanguages::ProbeFailed;
    let image = super::explorer_sparse::image().map_err(|_| failed)?;
    let parent = image
        .parent()
        .ok_or(failed)?
        .canonicalize()
        .map_err(|_| failed)?;
    let helper = parent.join("atd-sandbox-helper.exe");
    if helper.canonicalize().ok().as_ref() != Some(&helper) {
        return Err(failed);
    }
    let expected =
        option_env!("ATD_WINDOWS_PACKAGE_NAME").ok_or(OcrLanguages::PackageIdentityMissing)?;
    let mut stdout = tempfile::tempfile().map_err(|_| failed)?;
    let mut stderr = tempfile::tempfile().map_err(|_| failed)?;
    let mut child = Command::new(helper)
        .arg("ocr-status")
        .creation_flags(CREATE_NO_WINDOW.0)
        .stdin(Stdio::null())
        .stdout(stdout.try_clone().map_err(|_| failed)?)
        .stderr(stderr.try_clone().map_err(|_| failed)?)
        .spawn()
        .map_err(|_| failed)?;
    let deadline = Instant::now() + Duration::from_secs(3);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(failed);
            }
        }
    };
    if !status.success() {
        let stderr = read(&mut stderr)?;
        let text = String::from_utf8_lossy(&stderr);
        if text.contains("ocr_package_identity_missing:")
            || text.contains("ocr_package_identity_mismatch:")
        {
            return Err(OcrLanguages::PackageIdentityMissing);
        }
        return Err(failed);
    }
    let status: serde_json::Value =
        serde_json::from_slice(&read(&mut stdout)?).map_err(|_| failed)?;
    let family = status["packageFamilyName"].as_str().ok_or(failed)?;
    if !family
        .strip_prefix(expected)
        .is_some_and(|tail| tail.starts_with('_'))
        || status["appUserModelId"] != format!("{family}!SandboxHelper")
    {
        return Err(OcrLanguages::PackageIdentityMissing);
    }
    status["languages"]
        .as_array()
        .and_then(|langs| u32::try_from(langs.len()).ok())
        .ok_or(failed)
}

fn read(file: &mut File) -> Result<Vec<u8>, OcrLanguages> {
    let limit = 32 * 1024;
    let mut data = Vec::new();
    file.seek(SeekFrom::Start(0))
        .map_err(|_| OcrLanguages::ProbeFailed)?;
    file.take(limit + 1)
        .read_to_end(&mut data)
        .map_err(|_| OcrLanguages::ProbeFailed)?;
    if data.len() as u64 > limit {
        return Err(OcrLanguages::ProbeFailed);
    }
    Ok(data)
}
