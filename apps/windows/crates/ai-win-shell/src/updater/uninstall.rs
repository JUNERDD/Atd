use super::user_registry as registry;
use std::path::{Path, PathBuf};
use windows::core::w;

pub(super) const KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Atd";

pub(super) fn owner(current: &Path) -> Result<PathBuf, String> {
    let root = current.parent().ok_or("Missing Atd install root.")?;
    let current = root
        .join("current")
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let recorded = registry::text(KEY, w!("InstallLocation"))?
        .ok_or("The Atd uninstall registration is missing.")?;
    if Path::new(&recorded)
        .canonicalize()
        .map_err(|e| e.to_string())?
        != root.canonicalize().map_err(|e| e.to_string())?
        || registry::text(KEY, w!("DisplayIcon"))?
            .map(PathBuf::from)
            .and_then(|p| p.canonicalize().ok())
            != Some(current.join("atd-install-integration.exe"))
    {
        return Err("The uninstall entry belongs to another installation.".into());
    }
    Ok(root.to_owned())
}
pub(super) fn configure(current: &Path) -> Result<(), String> {
    let root = owner(current)?;
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let manifest = super::install_owner::installed_manifest(&root)?;
    if manifest.version.to_string() != env!("ATD_APP_VERSION") {
        return Err(
            "The running installer version does not match the installed application.".into(),
        );
    }
    let mut record = super::partial_arp::read()?;
    if !record.complete() {
        return Err("Cannot configure an incomplete SDK uninstall registration.".into());
    }
    let pin = option_env!("ATD_WINDOWS_PUBLISHER_SHA256").ok_or("Missing uninstall signer.")?;
    // The SDK runs --veloapp-updated before replacing the root Update.exe. Validate
    // against the running signed integrator's release, including both commands,
    // before the first write; the outer observer confirms the final root image.
    let commands = super::partial_arp::verify(&record, &root, &manifest, Some(pin))?;
    for (silent, observed) in [false, true].into_iter().zip(commands) {
        if observed != Some(super::arp_record::Command::Bootstrap) {
            let new = super::uninstall_bootstrap::command(current, silent)?;
            super::partial_arp::write_command(&mut record, silent, new)?;
        }
    }
    Ok(())
}
