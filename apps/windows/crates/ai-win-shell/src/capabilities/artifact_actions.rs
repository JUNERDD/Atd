use super::{
    actions,
    client::{Service, string},
    clipboard,
};
use ai_win_core::{
    capabilities::files::{open_without_confirmation, safe_name},
    localization::Locale,
};
use reqwest::Method;
use serde_json::{Value, json};
use std::{fs, io::Read, path::Path};
use windows::{
    Win32::{
        Foundation::HWND,
        System::Com::CoTaskMemFree,
        UI::Shell::{SHOpenFolderAndSelectItems, SHParseDisplayName},
    },
    core::HSTRING,
};

pub fn perform(
    owner: HWND,
    api: &Service,
    dir: &Path,
    params: &Value,
    locale: Locale,
) -> Result<Value, String> {
    let id = string(params, "artifactId")?;
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return Err("Invalid artifact id".into());
    }
    let res = api.request(
        &api.endpoint()?,
        Method::GET,
        &format!("/v1/resources/{id}"),
        None,
    )?;
    if !res.status().is_success() {
        return Err("Artifact download failed".into());
    }
    let disposition = res
        .headers()
        .get("content-disposition")
        .and_then(|h| h.to_str().ok())
        .unwrap_or("");
    let mut name = None;
    for param in disposition.split(';').skip(1).map(str::trim) {
        if let Some(raw) = param
            .strip_prefix("filename*=UTF-8''")
            .or_else(|| param.strip_prefix("filename*=utf-8''"))
        {
            let value =
                url::form_urlencoded::parse(format!("n={}", raw.replace('+', "%2B")).as_bytes())
                    .next()
                    .map(|(_, v)| v.into_owned());
            if value.as_deref().and_then(safe_name).is_some() {
                name = value;
                break;
            }
        } else if let Some(raw) = param.strip_prefix("filename=") {
            name = safe_name(raw.trim_matches('"')).map(str::to_owned);
        }
    }
    let name = name.unwrap_or_else(|| "artifact.bin".into());
    let mime = res
        .headers()
        .get("content-type")
        .and_then(|h| h.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_owned();
    let mut bytes = Vec::new();
    const MAX: u64 = 64 * 1024 * 1024;
    res.take(MAX + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "The artifact download was interrupted")?;
    if bytes.len() as u64 > MAX {
        return Err("Artifact exceeds the download limit".into());
    }
    let dir = dir.join("downloads").join(id);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let target = dir.join(&name);
    actions::write_download(&target, &bytes)?;
    match string(params, "operation")? {
        "open" => {
            let title = locale
                .text("windows.capabilities.openFile.title")
                .unwrap_or("Open downloaded file?");
            let body = locale
                .text("windows.capabilities.openFile.body")
                .unwrap_or("Windows will open %@. It may execute code on your computer.")
                .replace("%@", &name);
            if open_without_confirmation(&name) || actions::confirm(owner, title, &body) {
                actions::shell_open(owner, target.as_os_str())?;
            }
        }
        "copyPath" => clipboard::write(owner, &target.to_string_lossy())?,
        "reveal" => reveal(&target)?,
        _ => return Err("Unknown artifact action".into()),
    }
    Ok(json!({"id":id,"name":name,"size":bytes.len(),"type":mime}))
}

fn reveal(path: &Path) -> Result<(), String> {
    // SAFETY: SHParseDisplayName allocates one absolute PIDL; a null child list selects this
    // item in its containing folder. Shell does not acquire ownership.
    unsafe {
        let mut pidl = std::ptr::null_mut();
        SHParseDisplayName(&HSTRING::from(path.as_os_str()), None, &mut pidl, 0, None)
            .map_err(|e| e.to_string())?;
        let result = SHOpenFolderAndSelectItems(pidl, None, 0);
        CoTaskMemFree(Some(pidl.cast()));
        result.map_err(|e| e.to_string())
    }
}
