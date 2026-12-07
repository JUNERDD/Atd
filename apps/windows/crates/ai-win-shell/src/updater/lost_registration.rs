use super::{uninstall, uninstall_bootstrap, user_registry as registry};
use std::path::Path;
use windows::{
    Win32::System::Registry::*,
    core::{HSTRING, w},
};

/// current and its icon no longer exist, so bind the literal DOS or verbatim DOS paths
/// to the physical LocalAppData root. Do not resolve a different path through an alias.
pub(super) fn verify(
    root: &Path,
    manifest: &velopack::bundle::Manifest,
    kib: u32,
    pin: &str,
) -> Result<(), String> {
    let read = |name| {
        registry::text(uninstall::KEY, name)?
            .ok_or_else(|| "Incomplete pre-upgrade uninstall registration.".to_owned())
    };
    let plain = root
        .to_str()
        .and_then(|s| s.strip_prefix(r"\\?\"))
        .map(Path::new)
        .ok_or("Expected a local DOS path.")?;
    let location = read(w!("InstallLocation"))?;
    let icon = read(w!("DisplayIcon"))?;
    let forms = [root, plain];
    if !forms
        .iter()
        .any(|p| location.eq_ignore_ascii_case(&p.display().to_string()))
        || !forms.iter().any(|p| {
            icon.eq_ignore_ascii_case(
                &p.join("current")
                    .join("atd-install-integration.exe")
                    .display()
                    .to_string(),
            )
        })
    {
        return Err("Foreign location or icon in the pre-upgrade registration.".into());
    }
    for (key, quiet) in [
        (w!("UninstallString"), false),
        (w!("QuietUninstallString"), true),
    ] {
        let value = read(key)?;
        let commands = forms
            .iter()
            .map(|p| uninstall_bootstrap::for_leaf(&p.join("current"), quiet, pin))
            .collect::<Result<Vec<_>, _>>()?;
        if !commands.contains(&value) {
            return Err("The pre-upgrade uninstall command has a different owner.".into());
        }
    }
    let version = &manifest.version;
    if read(w!("DisplayName"))? != manifest.title
        || read(w!("Publisher"))? != manifest.authors
        || read(w!("DisplayVersion"))?
            != format!("{}.{}.{}", version.major, version.minor, version.patch)
        || !date(&read(w!("InstallDate"))?)
    {
        return Err(
            "The uninstall registration does not describe the signed previous release.".into(),
        );
    }
    for (key, expected) in [
        (w!("NoModify"), 1),
        (w!("NoRepair"), 1),
        (w!("Language"), 0x409),
        (w!("EstimatedSize"), kib),
    ] {
        if registry::read(uninstall::KEY, key, RRF_RT_REG_DWORD, 4)?.as_deref()
            != Some(expected.to_le_bytes().as_slice())
        {
            return Err("Incorrect pre-upgrade uninstall registration value.".into());
        }
    }
    let mut key = HKEY::default();
    let (mut entries, mut children) = (0, 0);
    // SAFETY: Read the exact fixed per-user key. The two mutable counters remain live.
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
            Some(&mut children),
            None,
            None,
            Some(&mut entries),
            None,
            None,
            None,
            None,
        );
        let _ = RegCloseKey(key);
        result.ok().map_err(|e| e.to_string())?;
    }
    if entries != 12 || children != 0 {
        return Err("The pre-upgrade registration contains an unknown value or subkey.".into());
    }
    Ok(())
}
fn date(s: &str) -> bool {
    if s.len() != 8 || !s.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let year = s[..4].parse::<i32>().ok();
    let month = s[4..6]
        .parse::<u8>()
        .ok()
        .and_then(|v| time::Month::try_from(v).ok());
    let day = s[6..].parse::<u8>().ok();
    matches!((year,month,day),(Some(y),Some(m),Some(d)) if y>=2000 && time::Date::from_calendar_date(y,m,d).is_ok())
}
