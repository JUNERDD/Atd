//! Unified Authenticode (`WinVerifyTrust` + `WTHelperProvDataFromStateData`) policy engine
//! parameterized by revocation mode, lifetime-signing flag, catalog source, and pin/profile rules.

use std::path::Path;

/// Revocation checking mode passed to `WinVerifyTrust`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RevocationMode {
    /// Local IPC / already-installed image verification (`WTD_CACHE_ONLY_URL_RETRIEVAL | WTD_DISABLE_MD2_MD4`).
    CacheOnly,
    /// Release updater verification (`WTD_REVOKE_WHOLECHAIN` + `WTD_REVOCATION_CHECK_CHAIN_EXCLUDE_ROOT`).
    Online,
}

/// Whether `WTD_LIFETIME_SIGNING_FLAG` is enforced on timestamped signatures.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LifetimeSigning {
    Respect,
    Enforce,
}

/// Signature container source: embedded PE/CAB Authenticode or a detached Windows `.cat` catalog.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CatalogSource<'a> {
    None,
    Detached { catalog_path: &'a Path },
}

/// Explicit trust verification policy for `verify_file`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AuthenticodePolicy<'a> {
    pub revocation: RevocationMode,
    pub lifetime_signing: LifetimeSigning,
    pub catalog: CatalogSource<'a>,
}

impl<'a> AuthenticodePolicy<'a> {
    pub const fn cache_only() -> Self {
        Self {
            revocation: RevocationMode::CacheOnly,
            lifetime_signing: LifetimeSigning::Respect,
            catalog: CatalogSource::None,
        }
    }

    pub const fn cache_only_detached(catalog_path: &'a Path) -> Self {
        Self {
            revocation: RevocationMode::CacheOnly,
            lifetime_signing: LifetimeSigning::Respect,
            catalog: CatalogSource::Detached { catalog_path },
        }
    }

    pub const fn online() -> Self {
        Self {
            revocation: RevocationMode::Online,
            lifetime_signing: LifetimeSigning::Respect,
            catalog: CatalogSource::None,
        }
    }

    pub const fn online_detached(catalog_path: &'a Path) -> Self {
        Self {
            revocation: RevocationMode::Online,
            lifetime_signing: LifetimeSigning::Respect,
            catalog: CatalogSource::Detached { catalog_path },
        }
    }

    pub const fn with_lifetime_signing(mut self, lifetime_signing: LifetimeSigning) -> Self {
        self.lifetime_signing = lifetime_signing;
        self
    }
}

/// Expected Azure Trusted Signing public profile, root SHA-256, and X.500 subject for release artifacts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ReleaseProfile<'a> {
    pub profile_eku_oid: &'a str,
    pub root_sha256_hex: &'a str,
    pub publisher_subject: &'a str,
}

/// Extracted leaf/chain/EKU identity from a live `WinVerifyTrust` provider state.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VerifiedSignature {
    pub leaf_sha256: [u8; 32],
    pub leaf_sha256_hex: String,
    pub root_sha256_hex: String,
    pub subject_x500: String,
    pub organization: String,
    pub ekus: Vec<String>,
}

impl VerifiedSignature {
    /// Verifies that the signature carries Code Signing, Microsoft Trusted Signing, and the
    /// unique public profile EKU OID, chained to `root_sha256_hex` with `publisher_subject`.
    pub fn verify_release_profile(&self, expected: &ReleaseProfile<'_>) -> Result<(), String> {
        if !is_unique_public_profile_oid(expected.profile_eku_oid)
            || !self.ekus.iter().any(|v| v == "1.3.6.1.4.1.311.97.1.0")
            || !self.ekus.iter().any(|v| v == expected.profile_eku_oid)
            || !self.ekus.iter().any(|v| v == "1.3.6.1.5.5.7.3.3")
            || self.root_sha256_hex != expected.root_sha256_hex
            || self.subject_x500 != expected.publisher_subject
        {
            return Err(
                "The verified signer does not match the approved release subject, profile EKU and root."
                    .into(),
            );
        }
        Ok(())
    }
}

/// Parses an exact 64-character lowercase hexadecimal SHA-256 certificate pin.
pub fn decode_sha256_pin(encoded: &str) -> Option<[u8; 32]> {
    if encoded.len() != 64
        || !encoded
            .bytes()
            .all(|ch| ch.is_ascii_digit() || (b'a'..=b'f').contains(&ch))
    {
        return None;
    }
    let mut digest = [0u8; 32];
    for (byte, pair) in digest.iter_mut().zip(encoded.as_bytes().as_chunks::<2>().0) {
        let hex = std::str::from_utf8(pair).ok()?;
        *byte = u8::from_str_radix(hex, 16).ok()?;
    }
    Some(digest)
}

/// Validates that `oid` is an Azure Trusted Signing unique public profile OID outside shared/private arcs.
pub fn is_unique_public_profile_oid(oid: &str) -> bool {
    let Some(suffix) = oid.strip_prefix("1.3.6.1.4.1.311.97.") else {
        return false;
    };
    let mut arcs = suffix.split('.');
    if matches!(arcs.next(), None | Some("0" | "1")) || arcs.next().is_none() {
        return false;
    }
    suffix.split('.').all(|arc| {
        !arc.is_empty()
            && (arc == "0" || !arc.starts_with('0'))
            && arc.bytes().all(|b| b.is_ascii_digit())
    })
}

#[cfg(windows)]
mod win;
#[cfg(windows)]
pub use win::*;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_only_lowercase_64_hex_certificate_pins() {
        assert_eq!(decode_sha256_pin(&"ab".repeat(32)), Some([0xab; 32]));
        for wrong in ["", &"ab".repeat(31), &"AB".repeat(32), &"à".repeat(32)] {
            assert!(decode_sha256_pin(wrong).is_none());
        }
    }

    #[test]
    fn enforces_unique_public_signing_profile_oid_arcs() {
        assert!(is_unique_public_profile_oid(
            "1.3.6.1.4.1.311.97.990309390.766961637.194916062.941502583"
        ));
        for rejected in [
            "1.3.6.1.5.5.7.3.3",
            "1.3.6.1.4.1.311.97.1.0",
            "1.3.6.1.4.1.311.97.1.4.1.22",
            "1.3.6.1.4.1.311.97.25.",
            "1.3.6.1.4.1.311.97.002.2",
            "1.3.6.1.4.1.311.97.2",
            "1.3.6.1.4.1.311.97.6.E",
        ] {
            assert!(!is_unique_public_profile_oid(rejected), "{rejected}");
        }
    }

    #[test]
    fn constructs_cache_only_and_online_policies_for_embedded_and_detached_catalogs() {
        let cat = Path::new("Atd.cat");
        assert_eq!(
            AuthenticodePolicy::cache_only(),
            AuthenticodePolicy {
                revocation: RevocationMode::CacheOnly,
                lifetime_signing: LifetimeSigning::Respect,
                catalog: CatalogSource::None,
            }
        );
        assert_eq!(
            AuthenticodePolicy::cache_only_detached(cat),
            AuthenticodePolicy {
                revocation: RevocationMode::CacheOnly,
                lifetime_signing: LifetimeSigning::Respect,
                catalog: CatalogSource::Detached { catalog_path: cat },
            }
        );
        assert_eq!(
            AuthenticodePolicy::online(),
            AuthenticodePolicy {
                revocation: RevocationMode::Online,
                lifetime_signing: LifetimeSigning::Respect,
                catalog: CatalogSource::None,
            }
        );
        assert_eq!(
            AuthenticodePolicy::online_detached(cat),
            AuthenticodePolicy {
                revocation: RevocationMode::Online,
                lifetime_signing: LifetimeSigning::Respect,
                catalog: CatalogSource::Detached { catalog_path: cat },
            }
        );
    }
}
