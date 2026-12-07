use super::{uninstall, user_registry};
use std::path::Path;
use windows::{
    Win32::System::Registry::*,
    core::{HSTRING, w},
};

// Velopack 1.2.161 writes these values one by one after fully extracting the installation.
// Check every existing value before allowing the SDK to resume writing the key.
pub(super) fn verify(root: &Path, manifest: &velopack::bundle::Manifest) -> Result<(), String> {
    let current = root.join("current");
    uninstall::owner(&current)?;
    let plain = root
        .to_str()
        .and_then(|s| s.strip_prefix(r"\\?\"))
        .ok_or("Missing local install root.")?;
    let mut matched = 0u32;
    for (key, property) in [
        (w!("DisplayIcon"), "icon"),
        (w!("InstallLocation"), "location"),
        (w!("DisplayName"), "name"),
        (w!("DisplayVersion"), "version"),
        (w!("Publisher"), "publisher"),
        (w!("InstallDate"), "date"),
        (w!("UninstallString"), "uninstall"),
        (w!("QuietUninstallString"), "quiet"),
    ] {
        let Some(value) = user_registry::text(uninstall::KEY, key)? else {
            continue;
        };
        let matches = match property {
            "name" => value == manifest.title,
            "version" => {
                value
                    == format!(
                        "{}.{}.{}",
                        manifest.version.major, manifest.version.minor, manifest.version.patch
                    )
            }
            "publisher" => value == manifest.authors,
            "date" => value.len() == 8 && value.bytes().all(|b| b.is_ascii_digit()),
            _ => [root, Path::new(plain)].iter().any(|form| {
                let expected = match property {
                    "location" => form.display().to_string(),
                    "icon" => form
                        .join("current/atd-install-integration.exe")
                        .display()
                        .to_string(),
                    _ => format!(
                        "\"{}\" --uninstall{}",
                        form.join("Update.exe").display(),
                        if property == "quiet" { " --silent" } else { "" }
                    ),
                };
                value.eq_ignore_ascii_case(&expected.replace('/', "\\"))
            }),
        };
        if !matches {
            return Err("Foreign value in the interrupted uninstall registration.".into());
        }
        matched += 1;
    }
    let mut key = HKEY::default();
    let mut subkeys = 0;
    let mut count = 0;
    // SAFETY: Open only the fixed HKCU key for inspection. Both output counts are live DWORDs.
    unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            &HSTRING::from(uninstall::KEY),
            None,
            KEY_READ,
            &mut key,
        )
        .ok()
        .map_err(|e| e.to_string())?;
        let result = RegQueryInfoKeyW(
            key,
            None,
            None,
            None,
            Some(&mut subkeys),
            None,
            None,
            Some(&mut count),
            None,
            None,
            None,
            None,
        );
        let _ = RegCloseKey(key);
        result.ok().map_err(|e| e.to_string())?;
    }
    if count != matched || subkeys != 0 {
        return Err(
            "Unrecognized value or subkey in the interrupted uninstall registration.".into(),
        );
    }
    Ok(())
}
