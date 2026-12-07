pub use ai_win_platform::identity::{
    HeldProcess, creation_time, current_sid, denied, final_nt_name as file_name, hold_image,
    io_error, known_folder, own, same_name, verify_atd, verify_atd_file,
};
use std::{ffi::OsStr, fs::File, io, path::Path};

use super::{product, signer::trusted_signer};

#[path = "arc_package.rs"]
mod arc_package;
#[path = "browser_install.rs"]
mod browser_install;

pub use arc_package::{VerifiedBrowserExt, verified_browser_process};

#[derive(Clone, Debug)]
pub struct BrowserIdentity {
    pub vendor: &'static str,
    pub label: &'static str,
    pub fingerprint: String,
}

pub fn verified_browser(file: &File, path: &Path) -> io::Result<BrowserIdentity> {
    let basename = path
        .file_name()
        .and_then(OsStr::to_str)
        .ok_or_else(denied)?;
    if !matches!(
        basename.to_ascii_lowercase().as_str(),
        "chrome.exe" | "msedge.exe" | "brave.exe"
    ) {
        return Err(denied());
    }
    let named = hold_image(path)?;
    let held_path = file_name(file)?;
    if !same_name(&held_path, &file_name(&named)?) {
        return Err(denied());
    }
    let signer = trusted_signer(file, path)?;
    let version = product::held_version(file)?;
    let product = product::identify(basename, &signer.organization, &version).ok_or_else(denied)?;
    if let Some(install_path) = product.install_path
        && !browser_install::standard_install(&held_path, install_path)
    {
        return Err(denied());
    }
    Ok(BrowserIdentity {
        vendor: product.vendor,
        label: product.label,
        fingerprint: signer.fingerprint,
    })
}
