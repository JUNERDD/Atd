use crate::{authenticode, physical, uninstall, uninstall_bootstrap, user_registry as registry};
use std::path::PathBuf;
use windows::{
    Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND},
        System::Registry::*,
    },
    core::{HSTRING, w},
};

pub(super) fn has_arp() -> Result<bool, String> {
    let mut key = HKEY::default();
    // SAFETY: Only the fixed per-user uninstall key is opened for inspection.
    unsafe {
        let status = RegOpenKeyExW(
            HKEY_CURRENT_USER,
            &HSTRING::from(uninstall::KEY),
            None,
            KEY_READ,
            &mut key,
        );
        if matches!(status, ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND) {
            return Ok(false);
        }
        status.ok().map_err(|e| e.to_string())?;
        RegCloseKey(key).ok().map_err(|e| e.to_string())?;
    }
    Ok(true)
}

pub fn check(require_installed: bool) -> Result<(), String> {
    check_with_setup(require_installed, None)
}
pub(super) fn check_with_setup(
    require_installed: bool,
    setup: Option<(&std::path::Path, &str)>,
) -> Result<(), String> {
    let root = physical::expected_root()?;
    let exists = root.try_exists().map_err(|e| e.to_string())?;
    let registered = has_arp()?;
    if !exists && !registered && !require_installed {
        return Ok(());
    }
    if exists && !registered && !require_installed {
        return super::interrupted::check(&root, setup, false);
    }
    if !exists || !registered {
        return Err("Atd cannot establish ownership of the existing installation or uninstall registration.".into());
    }
    if !require_installed
        && let Some(evidence) = setup
        && matches!(std::fs::symlink_metadata(root.join("current")), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
    {
        return super::lost_current::verify(&root, evidence);
    }
    if !require_installed
        && setup.is_some()
        && (registry::text(uninstall::KEY, w!("UninstallString"))?.is_none()
            || registry::text(uninstall::KEY, w!("QuietUninstallString"))?.is_none())
    {
        return super::interrupted::check(&root, setup, true);
    }
    let current = root.join("current");
    let _directories = physical::directories(&current)?;
    uninstall::owner(&current)?;
    let neutral = current.join("atd-install-integration.exe");
    let file = authenticode::hold(&neutral)?;
    physical::identity(&neutral, &file, false)?;
    let publisher = authenticode::embedded(&neutral, &file)?;
    publisher.release_profile()?;
    for path in [current.join("Atd.exe"), root.join("Update.exe")] {
        let file = authenticode::hold(&path)?;
        physical::identity(&path, &file, false)?;
        authenticode::product(&path, &file, &publisher.leaf)?;
    }
    let locator = velopack::locator::VelopackLocator::new(
        &velopack::locator::create_config_from_root_dir(&root),
    )
    .map_err(|e| e.to_string())?;
    if locator.get_manifest_id() != "Atd"
        || locator.get_current_bin_dir().canonicalize().ok() != Some(current.clone())
        || !locator
            .get_manifest()
            .main_exe
            .eq_ignore_ascii_case("atd-install-integration.exe")
    {
        return Err("Unexpected Atd installation manifest.".into());
    }
    // Reject a different command even when its path or leaf has a matching prefix.
    // Registrations written with DOS or verbatim DOS paths name the same checked objects.
    let plain = current
        .to_str()
        .and_then(|s| s.strip_prefix(r"\\?\"))
        .map(PathBuf::from)
        .ok_or("Expected a local Atd installation drive.")?;
    for (key, quiet) in [
        (w!("UninstallString"), false),
        (w!("QuietUninstallString"), true),
    ] {
        let observed =
            registry::text(uninstall::KEY, key)?.ok_or("Missing Atd uninstall command.")?;
        let mut owned = false;
        for form in [&current, &plain] {
            owned |= observed == uninstall_bootstrap::for_leaf(form, quiet, &publisher.leaf)?;
            let raw = form.parent().ok_or("Missing Atd root.")?.join("Update.exe");
            owned |= observed.eq_ignore_ascii_case(&format!(
                "\"{}\" --uninstall{}",
                raw.display(),
                if quiet { " --silent" } else { "" }
            ));
        }
        if !owned {
            return Err("The existing uninstall command belongs to another installer.".into());
        }
    }
    Ok(())
}
