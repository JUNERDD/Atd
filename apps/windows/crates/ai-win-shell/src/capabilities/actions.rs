use super::{client::string, file_dialogs};
use ai_win_core::{capabilities::files::safe_name, localization::Locale};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;
use windows::{
    Win32::{
        Foundation::HWND,
        UI::{Shell::ShellExecuteW, WindowsAndMessaging::*},
    },
    core::{HSTRING, PCWSTR},
};

pub fn confirm(owner: HWND, title: &str, body: &str) -> bool {
    // SAFETY: Native parent and string buffers remain live for the duration of the modal call.
    unsafe {
        MessageBoxW(
            Some(owner),
            &HSTRING::from(body),
            &HSTRING::from(title),
            MB_YESNO | MB_DEFBUTTON2 | MB_ICONWARNING,
        ) == IDYES
    }
}

pub fn shell_open(owner: HWND, target: &std::ffi::OsStr) -> Result<(), String> {
    // SAFETY: Target is a verified web URL or a selected, quarantined file.
    let result = unsafe {
        ShellExecuteW(
            Some(owner),
            windows::core::w!("open"),
            &HSTRING::from(target),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if result.0 as isize <= 32 {
        Err("Windows could not open this item".into())
    } else {
        Ok(())
    }
}

pub fn link(
    owner: HWND,
    input: &str,
    requester: Option<&str>,
    locale: Locale,
) -> Result<Value, String> {
    let url = url::Url::parse(input).map_err(|_| "Invalid web address")?;
    if !matches!(url.scheme(), "https" | "http")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Only web links can be opened".into());
    }
    if !super::cancellation::still_active() {
        return Ok(json!({}));
    }
    let title = locale
        .text("windows.capabilities.openLink.title")
        .unwrap_or("Open link?");
    if requester.is_none_or(|who| confirm(owner, title, &format!("{who}\n{}", url.as_str())))
        && super::cancellation::still_active()
    {
        shell_open(owner, url.as_str().as_ref())?;
    }
    Ok(json!({}))
}

pub fn write_download(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = path.parent().ok_or("File destination has no parent")?;
    let mut temp = NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    let mut stream = temp.path().as_os_str().to_os_string();
    stream.push(":Zone.Identifier");
    // Seal the same file with its Internet zone before publishing bytes under their final name.
    OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(stream)
        .and_then(|mut f| f.write_all(b"[ZoneTransfer]\r\nZoneId=3\r\n"))
        .map_err(|_| "Cannot mark this file's origin")?;
    temp.write_all(bytes).map_err(|e| e.to_string())?;
    temp.persist(path).map_err(|e| e.error.to_string())?;
    Ok(())
}

pub fn save(owner: HWND, params: &Value, renderer: bool) -> Result<Value, String> {
    let (name, bytes) = if renderer {
        let content = &params["content"];
        let mut name = string(params, "name")?.to_owned();
        let bytes = match string(content, "type")? {
            "text" => string(content, "text")?.as_bytes().to_owned(),
            "png" => {
                let data = STANDARD
                    .decode(string(content, "base64")?)
                    .map_err(|_| "Invalid base64 PNG")?;
                if data.len() > 16 * 1024 * 1024 || !data.starts_with(b"\x89PNG\r\n\x1a\n") {
                    return Err("Invalid PNG".into());
                }
                if !name.to_ascii_lowercase().ends_with(".png") {
                    name.push_str(".png");
                }
                data
            }
            _ => return Err("Unsupported file content".into()),
        };
        (name, bytes)
    } else {
        let data = STANDARD
            .decode(string(params, "bytesBase64")?)
            .map_err(|_| "Invalid base64 file")?;
        if data.len() > 8 * 1024 * 1024 {
            return Err("File is too large".into());
        }
        (string(params, "suggestedName")?.into(), data)
    };
    let target = file_dialogs::save(owner, &name)?;
    if let Some(path) = target
        && super::cancellation::still_active()
    {
        write_download(&path, &bytes)?;
        Ok(json!({"saved":true}))
    } else {
        Ok(json!({"saved":false}))
    }
}

pub fn picked_for_user_app(owner: HWND, params: &Value) -> Result<Value, String> {
    let paths = file_dialogs::pick(
        owner,
        &params["types"],
        params["multiple"].as_bool() == Some(true),
        false,
    )?;
    read_selected(&paths, true, || true)
}

pub(super) fn read_selected(
    paths: &[PathBuf],
    user_app: bool,
    active: impl Fn() -> bool,
) -> Result<Value, String> {
    use std::io::Read;

    let mut remaining = 3 * 1024 * 1024 - 64 * 1024;
    let mut files = Vec::new();
    for path in paths {
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .and_then(safe_name)
            .ok_or("Invalid file name")?;
        let cap = if user_app { 8 * 1024 * 1024 } else { remaining };
        let mut bytes = Vec::new();
        if !active() {
            return Err("The file request was cancelled.".into());
        }
        fs::File::open(path)
            .and_then(|f| f.take(cap + 1).read_to_end(&mut bytes))
            .map_err(|e| e.to_string())?;
        if bytes.len() as u64 > cap {
            return Err("The selected files exceed the size limit".into());
        }
        if !user_app {
            remaining -= bytes.len() as u64;
        }
        files.push(json!({"name":name,"bytesBase64":STANDARD.encode(bytes)}));
    }
    Ok(json!({"files":files}))
}
