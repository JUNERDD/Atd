use super::{
    authenticode, explorer_sparse, install_owner,
    member::Member,
    package, physical,
    policy::{ARCH, Asset},
    transition,
};
use std::{
    collections::HashSet,
    fs::File,
    io::Read,
    path::Path,
    thread,
    time::{Duration, Instant},
};

/// The observer is a copy of the signed target neutral executable outside the install.
/// Its success means the SDK finished and the new installation is independently readable.
pub(super) fn wait(observer: &Path, target: &str) -> Result<(), String> {
    let root = physical::expected_root()?;
    if target != env!("ATD_APP_VERSION")
        || observer
            .canonicalize()
            .map_err(|e| e.to_string())?
            .starts_with(&root)
    {
        return Err("Run the signed target version's observer outside the installation.".into());
    }
    let installed = root.join("current");
    let deadline = Instant::now() + Duration::from_secs(180);
    loop {
        if !transition::in_progress()? {
            let version = velopack::locator::VelopackLocator::new(
                &velopack::locator::create_config_from_root_dir(&root),
            )
            .map(|l| l.get_manifest_version_full_string());
            if version.as_deref().ok() == Some(target) {
                break;
            }
        }
        if Instant::now() >= deadline {
            return Err(format!("Atd did not finish switching to {target}."));
        }
        thread::sleep(Duration::from_millis(100));
    }
    let _gate = transition::begin()?;
    install_owner::check(true)?;
    let _image = physical::directories(&installed)?;
    let dir = root.join("packages");
    let _package_dir = physical::directories(&dir)?;
    let asset: Asset = serde_json::from_reader(
        authenticode::hold(&dir.join("atd-pending.json"))?.take(128 * 1024),
    )
    .map_err(|e| e.to_string())?;
    if asset.version != target || asset.kind != "Full" {
        return Err("Wrong pending installation receipt.".into());
    }
    let evidence = package::metadata_cached(&dir, &asset)?;
    if Some(evidence.leaf_sha256.as_str()) != option_env!("ATD_WINDOWS_PUBLISHER_SHA256") {
        return Err("Observer identity does not match the signed target release.".into());
    }
    let archive = package::verify_cached(&dir, &asset, &dir.join(&asset.file_name), true)?;
    let locator = velopack::locator::VelopackLocator::new(
        &velopack::locator::create_config_from_root_dir(&root),
    )
    .map_err(|e| e.to_string())?;
    if locator.get_manifest_version_full_string() != target
        || locator.get_manifest_channel() != format!("win-{ARCH}")
    {
        return Err("The installed Velopack release changed.".into());
    }
    installed_members(&archive, &root, &installed, &evidence.leaf_sha256)?;
    explorer_sparse::confirm_target(&installed)?;
    Ok(())
}

fn installed_members(
    archive: &File,
    root: &Path,
    current: &Path,
    leaf: &str,
) -> Result<(), String> {
    let mut zip = zip::ZipArchive::new(archive).map_err(|e| e.to_string())?;
    let mut observed = HashSet::new();
    let mut protected = Vec::new();
    for index in 0..zip.len() {
        let mut entry = zip.by_index(index).map_err(|e| e.to_string())?;
        let relative = entry
            .name()
            .strip_prefix("lib/")
            .and_then(|s| s.split_once('/'))
            .map(|(_, p)| p);
        let Some(relative) = relative else {
            continue;
        };
        let is_msix = matches!(relative, "Atd.Base.msix" | "Atd.Explorer.msix");
        let Some(name) = package::PRODUCTS
            .iter()
            .copied()
            .find(|p| p.eq_ignore_ascii_case(relative))
            .or(is_msix.then_some(relative))
        else {
            continue;
        };
        let dest = match name {
            "Squirrel.exe" => root.join("Update.exe"),
            "Atd_ExecutionStub.exe" => root.join("Atd.exe"),
            _ => current.join(name),
        };
        observed.insert(name.to_string());
        let mut held = authenticode::hold(&dest)?;
        physical::identity(&dest, &held, false)?;
        let source =
            Member::extract(&mut entry, &mut std::io::sink()).map_err(|e| e.to_string())?;
        source.verify(&mut held).map_err(|e| e.to_string())?;
        authenticode::product(&dest, &held, leaf)?;
        protected.push(held);
    }
    if package::PRODUCTS.iter().any(|p| !observed.contains(*p))
        || !observed.contains("Atd.Base.msix")
    {
        return Err("Missing target release members.".into());
    }
    Ok(())
}
