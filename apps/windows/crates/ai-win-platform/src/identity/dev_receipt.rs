//! ECDSA P-256 build-receipt verification for local Debug Windows binaries (`atd-dev-programs.json`).

use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    io::{self, Read},
    path::Path,
};
use windows::{Win32::Security::Cryptography::*, core::PCWSTR};

use super::{denied, hold_image, io_error};

const LIMIT: u64 = 16_384;

pub fn hashes(path: &Path) -> io::Result<BTreeMap<String, String>> {
    let key = option_env!("ATD_WINDOWS_DEV_PROGRAMS_P256").ok_or_else(denied)?;
    let public = public_key(key)?;
    let mut bytes = Vec::new();
    hold_image(&path.with_file_name("atd-dev-programs.json"))?
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)?;
    let mut signature = Vec::new();
    hold_image(&path.with_file_name("atd-dev-programs.sig"))?
        .take(65)
        .read_to_end(&mut signature)?;
    if bytes.len() as u64 > LIMIT || signature.len() != 64 {
        return Err(denied());
    }
    verify(&public, &bytes, &signature)?;
    Ok(serde_json::from_slice(&bytes)?)
}

fn public_key(hex: &str) -> io::Result<[u8; 72]> {
    if hex.len() != 128 {
        return Err(denied());
    }
    let mut public = [0u8; 72];
    public[..4].copy_from_slice(&BCRYPT_ECDSA_PUBLIC_P256_MAGIC.to_le_bytes());
    public[4..8].copy_from_slice(&32u32.to_le_bytes());
    for (i, byte) in public[8..].iter_mut().enumerate() {
        let pair = hex.get(i * 2..i * 2 + 2).ok_or_else(denied)?;
        *byte = u8::from_str_radix(pair, 16).map_err(|_| denied())?;
    }
    Ok(public)
}

fn verify(public: &[u8; 72], message: &[u8], signature: &[u8]) -> io::Result<()> {
    let digest = Sha256::digest(message);
    // SAFETY: The algorithm and key are local owned handles. All input slices remain live.
    unsafe {
        let mut algorithm = BCRYPT_ALG_HANDLE::default();
        BCryptOpenAlgorithmProvider(
            &mut algorithm,
            BCRYPT_ECDSA_P256_ALGORITHM,
            PCWSTR::null(),
            BCRYPT_OPEN_ALGORITHM_PROVIDER_FLAGS(0),
        )
        .ok()
        .map_err(io_error)?;
        let mut key = BCRYPT_KEY_HANDLE::default();
        let imported =
            BCryptImportKeyPair(algorithm, None, BCRYPT_ECCPUBLIC_BLOB, &mut key, public, 0)
                .ok()
                .map_err(io_error);
        let result = imported.and_then(|()| {
            let result = BCryptVerifySignature(key, None, &digest, signature, BCRYPT_FLAGS(0))
                .ok()
                .map_err(|_| denied());
            let _ = BCryptDestroyKey(key);
            result
        });
        let _ = BCryptCloseAlgorithmProvider(algorithm, 0);
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_signed_build_receipt_and_rejects_payload_tampering() {
        let public = public_key("c3b72c15506591fa52f7d995cfad88d5873df8f402ab876057c467c8df295924a078ff0904b8dfd4a04d166acaec6abce200b0280830fb1c89ed6cba9688570f").unwrap();
        let signature: [u8; 64] = [
            162, 179, 116, 249, 26, 54, 178, 24, 38, 20, 71, 67, 83, 229, 72, 207, 146, 226, 238,
            66, 105, 57, 210, 152, 154, 77, 132, 113, 242, 56, 207, 37, 242, 60, 122, 225, 140, 66,
            221, 93, 29, 16, 235, 103, 191, 183, 181, 188, 154, 147, 113, 77, 240, 248, 191, 243,
            186, 153, 212, 203, 158, 233, 55, 153,
        ];
        assert!(verify(&public, b"{\"Atd.exe\":\"synthetic\"}", &signature).is_ok());
        assert!(verify(&public, b"{\"Atd.exe\":\"modified\"}", &signature).is_err());
    }

    #[test]
    fn malformed_build_key_and_forged_signature_are_refused() {
        assert!(public_key("invalid").is_err());
        assert!(public_key(&"è".repeat(64)).is_err());
        let invalid_key = public_key(&"0".repeat(128)).unwrap();
        assert!(verify(&invalid_key, b"{}", &[0; 64]).is_err());
    }
}
