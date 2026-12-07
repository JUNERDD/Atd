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
    for (name, silent, old_flag) in [
        (w!("UninstallString"), false, ""),
        (w!("QuietUninstallString"), true, " --silent"),
    ] {
        let value = registry::text(KEY, name)?.ok_or("Missing Velopack uninstall command.")?;
        let new = super::uninstall_bootstrap::command(current, silent)?;
        if value.eq_ignore_ascii_case(&new) {
            continue;
        }
        let old = split_program(&value, &format!(" --uninstall{old_flag}"))
            .ok_or("Unexpected uninstall command.")?;
        let old = Path::new(old).canonicalize().map_err(|e| e.to_string())?;
        // Velopack may write the path of the running versioned updater after a delta handoff.
        let canonical = root.canonicalize().map_err(|e| e.to_string())?;
        if old
            .file_name()
            .is_none_or(|name| !name.eq_ignore_ascii_case("Update.exe"))
            || !(old == canonical.join("Update.exe")
                || old.parent().and_then(Path::parent)
                    == Some(canonical.join("packages").as_path()))
        {
            return Err("Another installer owns the uninstall command.".into());
        }
        registry::set_text(KEY, name, &new)?;
        if registry::text(KEY, name)?.as_deref() != Some(&new) {
            return Err("Could not confirm the Atd uninstall command.".into());
        }
    }
    Ok(())
}
fn split_program<'a>(command: &'a str, tail: &str) -> Option<&'a str> {
    command
        .strip_suffix(tail)?
        .strip_prefix('"')?
        .strip_suffix('"')
}
