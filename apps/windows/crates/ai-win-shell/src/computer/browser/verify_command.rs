use super::{addon_installs, attestation, paths};
use ai_win_driver_kit::computer::validation::valid_sha256_hex;
use std::{ffi::OsString, path::Path, process::ExitCode};

/// Inspect a staged installation before distribution. Use the normal shell's pinned Node and
/// add-on verifier, without connecting to a service or executing any file from the candidate.
pub(crate) fn verify_browser_command(args: &[OsString]) -> Option<ExitCode> {
    if args.first()?.to_str()? != "--verify-browser-addon" {
        return None;
    }
    Some(match inspect(args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("Browser add-on verification failed: {error}");
            ExitCode::FAILURE
        }
    })
}

fn inspect(args: &[OsString]) -> Result<(), String> {
    let [_, directory, version, archive] = args else {
        return Err(
            "Expected an absolute install directory, add-on version and archive SHA-256".into(),
        );
    };
    let archive = archive
        .to_str()
        .filter(|s| valid_sha256_hex(s))
        .ok_or("Invalid archive SHA-256")?;
    let version = version.to_str().ok_or("Invalid add-on version")?;
    let path = Path::new(directory);
    let (root, _lock) = paths::fixed_root(path).map_err(|e| e.to_string())?;
    if !paths::same_path(&root, path) {
        return Err("The add-on directory is redirected".into());
    }
    attestation::verify(&root, &addon_installs::node_path()?, version, archive)?;
    Ok(())
}
