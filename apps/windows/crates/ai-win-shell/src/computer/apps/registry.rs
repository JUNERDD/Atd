use super::catalog::{Application, app, executable};
use std::{collections::BTreeMap, path::Path};
use windows::{
    Win32::System::Registry::*,
    core::{HSTRING, PCWSTR, PWSTR},
};

fn value(key: HKEY, sub: &HSTRING, name: PCWSTR) -> Option<String> {
    let mut bytes = 32768;
    let mut buf = vec![0u16; bytes as usize / 2];
    // SAFETY: bounded UTF-16 output buffer remains alive and RegGetValueW null-terminates it.
    unsafe {
        RegGetValueW(
            key,
            sub,
            name,
            RRF_RT_REG_SZ,
            None,
            Some(buf.as_mut_ptr().cast()),
            Some(&mut bytes),
        )
        .ok()
        .ok()?
    };
    String::from_utf16(&buf[..buf.iter().position(|c| *c == 0)?]).ok()
}

pub(super) fn extend(entries: &mut BTreeMap<String, Application>) {
    for hive in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        for uninstall in [false, true] {
            let key = HSTRING::from(if uninstall {
                r"Software\Microsoft\Windows\CurrentVersion\Uninstall"
            } else {
                r"Software\Microsoft\Windows\CurrentVersion\App Paths"
            });
            let mut handle = HKEY::default();
            // SAFETY: read-only registry enumeration, no values are used as commands.
            unsafe {
                if RegOpenKeyExW(hive, &key, None, KEY_READ, &mut handle).is_err() {
                    continue;
                }
                for index in 0..4096 {
                    let mut name = [0u16; 256];
                    let mut len = name.len() as u32;
                    if RegEnumKeyExW(
                        handle,
                        index,
                        Some(PWSTR(name.as_mut_ptr())),
                        &mut len,
                        None,
                        None,
                        None,
                        None,
                    )
                    .is_err()
                    {
                        break;
                    }
                    let sub = HSTRING::from_wide(&name[..len as usize]);
                    let field = if uninstall {
                        windows::core::w!("DisplayIcon")
                    } else {
                        PCWSTR::null()
                    };
                    let Some(raw) = value(handle, &sub, field) else {
                        continue;
                    };
                    let raw = raw
                        .rsplit_once(',')
                        .filter(|(_, i)| i.parse::<i32>().is_ok())
                        .map_or(raw.as_str(), |(p, _)| p);
                    let Some(path) = executable(Path::new(raw.trim_matches('"'))) else {
                        continue;
                    };
                    let label = if uninstall {
                        value(handle, &sub, windows::core::w!("DisplayName"))
                    } else {
                        None
                    }
                    .unwrap_or_else(|| {
                        path.file_stem()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .into_owned()
                    });
                    let item = app(path, label);
                    entries.entry(item.id.clone()).or_insert(item);
                }
                let _ = RegCloseKey(handle);
            }
        }
    }
}
