use crate::{authenticode, partial_arp, physical, uninstall};
use std::{io::Read, path::Path};
use windows::{
    Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND},
        System::Registry::*,
    },
    core::HSTRING,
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
        return super::interrupted::check(&root, setup, None);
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
    let record = partial_arp::read()?;
    if !record.complete() {
        if require_installed || setup.is_none() {
            return Err(
                "An incomplete uninstall registration requires its original signed Setup.".into(),
            );
        }
        super::interrupted::check(&root, setup, Some(&record))?;
        return partial_arp::unchanged(&record);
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
    partial_arp::verify(
        &record,
        &root,
        &installed_manifest(&root)?,
        Some(&publisher.leaf),
    )?;
    partial_arp::unchanged(&record)
}

// VelopackLocator::new probes writability and can create a fallback locator.
// Ownership inspection may open only the authorized installation for reading.
pub(super) fn installed_manifest(root: &Path) -> Result<velopack::bundle::Manifest, String> {
    if root != physical::expected_root()? {
        return Err("Unexpected per-user installation root.".into());
    }
    let current = root.join("current");
    let _dirs = physical::directories(&current)?;
    let path = current.join("sq.version");
    let mut file = authenticode::hold(&path)?;
    physical::identity(&path, &file, false)?;
    if file.metadata().map_err(|e| e.to_string())?.len() > 256 * 1024 {
        return Err("Oversize installed Velopack manifest.".into());
    }
    let mut xml = String::new();
    file.read_to_string(&mut xml).map_err(|e| e.to_string())?;
    let manifest = velopack::bundle::read_manifest_from_string(&xml).map_err(|e| e.to_string())?;
    if manifest.id != "Atd"
        || manifest.channel != format!("win-{}", super::policy::ARCH)
        || !manifest
            .main_exe
            .eq_ignore_ascii_case("atd-install-integration.exe")
    {
        return Err("Unexpected installed Atd package identity.".into());
    }
    Ok(manifest)
}
