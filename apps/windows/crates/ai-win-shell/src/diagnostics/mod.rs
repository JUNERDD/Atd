mod env_checks;
pub(crate) mod jobs;
use ai_win_core::diagnostics::bundle::{Bundle, MAX_LOG, Source};
use serde_json::{Value, json};
use std::{
    io::{Read, Seek, SeekFrom},
    path::Path,
};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

pub fn now() -> String {
    OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .expect("UTC timestamp")
}

pub fn report(
    health: crate::lifecycle::Snapshot,
    ring: Value,
    startup: ai_win_core::diagnostics::startup::Startup,
    ocr: ai_win_core::diagnostics::readiness::OcrLanguages,
) -> Value {
    json!({"capturedAt":now(),"appVersion":env!("ATD_APP_VERSION"),"buildNumber":env!("ATD_APP_BUILD_NUMBER"),
        "isDevelopment":cfg!(debug_assertions),"serviceState":health.state,
        "serviceFailureCode":health.code,"serviceFailureSummary":health.summary,
        "checks":env_checks::checks(startup, ocr),"rings":[ring]})
}

pub fn bundle(dir: &Path, env: &Value, breadcrumbs: &Value) -> Bundle {
    let mut bundle = Bundle::default();
    bundle.add(Source::Environment, Some(env.to_string().as_bytes()));
    bundle.add(
        Source::Breadcrumbs,
        Some(breadcrumbs.to_string().as_bytes()),
    );
    let tail = read_tail(dir).ok();
    bundle.add(Source::ServiceLog, tail.as_deref());
    bundle
}
fn read_tail(dir: &Path) -> std::io::Result<Vec<u8>> {
    use std::{
        ffi::OsString,
        os::windows::{ffi::OsStringExt, io::AsRawHandle},
    };
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{FILE_NAME_NORMALIZED, GetFinalPathNameByHandleW},
    };
    let expected = dir.canonicalize()?.join("logs/service.log");
    let mut file = std::fs::File::open(&expected)?;
    let mut path = vec![0u16; 32768];
    // SAFETY: The verified handle is the one read below, even if a pathname is replaced.
    let len = unsafe {
        GetFinalPathNameByHandleW(
            HANDLE(file.as_raw_handle()),
            &mut path,
            FILE_NAME_NORMALIZED,
        )
    } as usize;
    if len == 0 || len >= path.len() || OsString::from_wide(&path[..len]) != expected.as_os_str() {
        return Err(std::io::Error::other("Unexpected diagnostic log path"));
    }
    let start = file.metadata()?.len().saturating_sub(MAX_LOG as u64);
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    file.take(MAX_LOG as u64).read_to_end(&mut bytes)?;
    if start > 0 {
        let first_line = bytes
            .iter()
            .position(|b| *b == b'\n')
            .map_or(bytes.len(), |i| i + 1);
        bytes.drain(..first_line);
    }
    Ok(bytes)
}
