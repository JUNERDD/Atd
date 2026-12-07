use ai_win_platform::{
    authenticode::{AuthenticodePolicy, verify_appx_p7x_leaf, verify_file},
    identity::denied,
};
use std::{fs::File, io, path::Path};

#[derive(Debug)]
pub struct Signer {
    pub organization: String,
    pub fingerprint: String,
}

pub fn trusted_signer(file: &File, path: &Path) -> io::Result<Signer> {
    let verified =
        verify_file(path, file, AuthenticodePolicy::cache_only()).map_err(|_| denied())?;
    Ok(Signer {
        organization: verified.organization,
        fingerprint: verified.leaf_sha256_hex,
    })
}

pub fn appx_signature_matches(file: &File, fingerprint: &str) -> io::Result<()> {
    verify_appx_p7x_leaf(file, fingerprint)
}
