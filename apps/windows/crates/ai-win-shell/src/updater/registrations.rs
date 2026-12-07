// The sparse manifest owns AUMID/Toast/COM and its Start menu entry. NativeMessagingHosts
// registrations are optional and per-user. Remove only the exact configuration this shell owns.
use super::authenticode::hold;
use serde_json::Value;
use std::{
    ffi::OsString,
    io::Read,
    os::windows::ffi::OsStringExt,
    path::{Path, PathBuf},
};
use windows::{
    Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND},
        System::Registry::*,
    },
    core::{HSTRING, PCWSTR},
};

pub(super) fn remove_owned(root: &Path) -> Result<(), String> {
    let local = PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("Missing LOCALAPPDATA.")?);
    let (app, host) = if cfg!(debug_assertions) {
        ("com.junerdd.ai.dev", "com.junerdd.atd.chrome.dev")
    } else {
        ("com.junerdd.ai", "com.junerdd.atd.chrome")
    };
    let path = local
        .join(app)
        .join("NativeMessagingHosts")
        .join(format!("{host}.json"));
    if !path.try_exists().map_err(|e| e.to_string())? {
        return Ok(());
    }
    let file = hold(&path)?;
    let manifest: Value =
        serde_json::from_reader((&file).take(65536)).map_err(|e| e.to_string())?;
    let image = root.join("atd-chrome-host.exe");
    if manifest["name"] != host
        || manifest["type"] != "stdio"
        || manifest["path"]
            .as_str()
            .and_then(|s| Path::new(s).canonicalize().ok())
            != Some(image.canonicalize().map_err(|e| e.to_string())?)
    {
        return Ok(());
    }
    for browser in [
        r"Google\Chrome",
        r"Microsoft\Edge",
        r"BraveSoftware\Brave-Browser",
        "Chromium",
    ] {
        let key = HSTRING::from(format!(r"Software\{browser}\NativeMessagingHosts\{host}"));
        for view in [KEY_WOW64_32KEY, KEY_WOW64_64KEY] {
            remove_value(&key, view, &path)?;
        }
    }
    // The small manifest can be shared by multiple browser registrations. Leave the file
    // together with user data; no browser points to it after successful cleanup.
    Ok(())
}

fn remove_value(key: &HSTRING, view: REG_SAM_FLAGS, path: &Path) -> Result<(), String> {
    let mut opened = HKEY::default();
    // SAFETY: Fixed per-user subkey and registry view. The handle stays live for the value
    // read, conditional deletion, and empty-key check, and is always closed.
    unsafe {
        let result = RegOpenKeyExW(
            HKEY_CURRENT_USER,
            key,
            None,
            KEY_QUERY_VALUE | KEY_SET_VALUE | view,
            &mut opened,
        );
        if matches!(result, ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND) {
            return Ok(());
        }
        result.ok().map_err(|e| e.to_string())?;
        let result = (|| {
            let mut words = vec![0u16; 32768];
            let mut size = (words.len() * 2) as u32;
            let result = RegGetValueW(
                opened,
                PCWSTR::null(),
                PCWSTR::null(),
                RRF_RT_REG_SZ,
                None,
                Some(words.as_mut_ptr().cast()),
                Some(&mut size),
            );
            if result == ERROR_FILE_NOT_FOUND {
                return Ok(());
            }
            result.ok().map_err(|e| e.to_string())?;
            if size < 2 || !size.is_multiple_of(2) || words[size as usize / 2 - 1] != 0 {
                return Err("Invalid native host registry path.".into());
            }
            let actual = OsString::from_wide(&words[..size as usize / 2 - 1]);
            if Path::new(&actual) != path {
                return Ok(());
            }
            RegDeleteValueW(opened, PCWSTR::null())
                .ok()
                .map_err(|e| e.to_string())?;
            let mut children = 0;
            let mut values = 0;
            RegQueryInfoKeyW(
                opened,
                None,
                None,
                None,
                Some(&mut children),
                None,
                None,
                Some(&mut values),
                None,
                None,
                None,
                None,
            )
            .ok()
            .map_err(|e| e.to_string())?;
            if children == 0 && values == 0 {
                RegDeleteKeyExW(HKEY_CURRENT_USER, key, view.0, None)
                    .ok()
                    .map_err(|e| e.to_string())?;
            }
            Ok(())
        })();
        let _ = RegCloseKey(opened);
        result
    }
}
