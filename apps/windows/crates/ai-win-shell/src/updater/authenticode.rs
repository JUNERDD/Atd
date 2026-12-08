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
    verify_file(path, file, AuthenticodePolicy::cache_only()).map(Signature::from_verified)
}

pub fn product(path: &Path, file: &File, expected: &str) -> Result<(), String> {
    verify_product(path, file, expected, AuthenticodePolicy::cache_only())
}

pub fn product_online(path: &Path, file: &File, expected: &str) -> Result<(), String> {
    verify_product(path, file, expected, AuthenticodePolicy::online())
}

fn verify_product(
    path: &Path,
    file: &File,
    expected: &str,
    policy: AuthenticodePolicy<'_>,
) -> Result<(), String> {
    let signer = verify_file(path, file, policy).map(Signature::from_verified)?;
    signer.release_profile()?;
    if signer.leaf != expected {
        return Err(format!("Unexpected product signing leaf for {path:?}."));
    }
    Ok(())
}

/// The catalog and member stay locked against writes/deletion throughout WinVerifyTrust.
pub fn catalog_member(cat: &Path, path: &Path, member: &File) -> Result<String, String> {
    verify_catalog_member(path, member, AuthenticodePolicy::online_detached(cat))
}

/// Verifies a local cataloged file against an already-present detached `.cat` without network revocation fetches.
pub fn catalog_member_cached(cat: &Path, path: &Path, member: &File) -> Result<String, String> {
    verify_catalog_member(path, member, AuthenticodePolicy::cache_only_detached(cat))
}

fn verify_catalog_member(
    path: &Path,
    member: &File,
    policy: AuthenticodePolicy<'_>,
) -> Result<String, String> {
    let signer = verify_file(path, member, policy).map(Signature::from_verified)?;
    signer.release_profile()?;
    Ok(signer.leaf)
}
