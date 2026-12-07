use ai_win_platform::{
    authenticode::{AuthenticodePolicy, ReleaseProfile, VerifiedSignature, verify_file},
    identity::{file_sha256_hex, hold_regular_file},
};
use std::{fs::File, path::Path};

#[derive(Debug)]
pub struct Signature {
    pub leaf: String,
    pub subject: String,
    inner: VerifiedSignature,
}

impl Signature {
    fn from_verified(inner: VerifiedSignature) -> Self {
        Self {
            leaf: inner.leaf_sha256_hex.clone(),
            subject: inner.subject_x500.clone(),
            inner,
        }
    }

    pub fn release_profile(&self) -> Result<(), String> {
        let profile_eku_oid =
            option_env!("ATD_WINDOWS_SIGNING_PROFILE_EKU").ok_or("Missing signing profile EKU.")?;
        let (Some(root_sha256_hex), Some(publisher_subject)) = (
            option_env!("ATD_WINDOWS_SIGNING_ROOT_SHA256"),
            option_env!("ATD_WINDOWS_PACKAGE_PUBLISHER"),
        ) else {
            return Err(
                "The verified signer does not match the approved release subject, profile EKU and root."
                    .into(),
            );
        };
        if self.subject.is_empty() {
            return Err("Invalid signing subject.".into());
        }
        self.inner.verify_release_profile(&ReleaseProfile {
            profile_eku_oid,
            root_sha256_hex,
            publisher_subject,
        })
    }
}

pub fn hold(path: &Path) -> Result<File, String> {
    hold_regular_file(path).map_err(|e| format!("Cannot open {path:?} for verification: {e}"))
}

pub fn sha256(file: &mut File) -> Result<String, String> {
    file_sha256_hex(file).map_err(|e| e.to_string())
}

pub fn embedded(path: &Path, file: &File) -> Result<Signature, String> {
    verify_file(path, file, AuthenticodePolicy::online()).map(Signature::from_verified)
}

pub fn product(path: &Path, file: &File, expected: &str) -> Result<(), String> {
    let signer = embedded(path, file)?;
    signer.release_profile()?;
    if signer.leaf != expected {
        return Err(format!("Unexpected product signing leaf for {path:?}."));
    }
    Ok(())
}

/// The catalog and member stay locked against writes/deletion throughout WinVerifyTrust.
pub fn catalog_member(cat: &Path, path: &Path, member: &File) -> Result<String, String> {
    let signer = verify_file(path, member, AuthenticodePolicy::online_detached(cat))
        .map(Signature::from_verified)?;
    signer.release_profile()?;
    Ok(signer.leaf)
}
