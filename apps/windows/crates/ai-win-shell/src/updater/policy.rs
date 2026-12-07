use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const LIMIT: u64 = 512 * 1024 * 1024;
pub const ARCH: &str = if cfg!(target_arch = "aarch64") {
    "arm64"
} else {
    "x64"
};

pub fn version(value: &str) -> Result<(u16, u16, u16, u16), String> {
    fn component(s: &str) -> Option<u16> {
        let n: u16 = s.parse().ok()?;
        (s == n.to_string()).then_some(n)
    }
    let (base, candidate) = value
        .split_once("-rc.")
        .map_or((value, None), |(a, b)| (a, Some(b)));
    let mut parts = base.split('.').map(component);
    let invalid = "Invalid Windows release version.";
    let major = parts.next().flatten().ok_or(invalid)?;
    let minor = parts.next().flatten().ok_or(invalid)?;
    let patch = parts.next().flatten().ok_or(invalid)?;
    if parts.next().is_some() {
        return Err(invalid.into());
    }
    let revision = match candidate {
        Some(s) => component(s)
            .filter(|n| (1..=21843).contains(n))
            .ok_or(invalid)?,
        None => u16::MAX,
    };
    Ok((major, minor, patch, revision))
}

pub fn upgrade(current: &str, target: &str) -> Result<bool, String> {
    let advances = version(target)? > version(current)?;
    Ok(advances && (current.contains("-rc.") || !target.contains("-rc.")))
}

pub fn digest(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|v| v.is_ascii_digit() || (b'a'..=b'f').contains(&v))
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "PascalCase")]
pub struct Asset {
    pub package_id: String,
    pub version: String,
    #[serde(rename = "Type")]
    pub kind: String,
    pub file_name: String,
    #[serde(rename = "SHA256")]
    pub sha256: String,
    pub size: u64,
}

impl Asset {
    pub fn check(&self) -> Result<(), String> {
        version(&self.version)?;
        let ty = match self.kind.as_str() {
            "Full" => "full",
            "Delta" => "delta",
            _ => return Err("Unknown Velopack asset kind.".into()),
        };
        if self.file_name != format!("Atd-{}-win-{ARCH}-{ty}.nupkg", self.version)
            || self.package_id != "Atd"
            || !(1..LIMIT).contains(&self.size)
            || !digest(&self.sha256.to_ascii_lowercase())
        {
            return Err(
                "Invalid package identity, architecture, size or digest in update feed.".into(),
            );
        }
        Ok(())
    }
    pub fn sidecar(&self, ext: &str) -> String {
        format!("Atd-{}-win-{ARCH}.{ext}", self.version)
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Trust {
    pub version: String,
    pub arch: String,
    pub flavor: String,
    pub package_id: String,
    #[serde(default, deserialize_with = "rehearsal_id")]
    pub rehearsal_id: Option<String>,
    pub delta_base_version: Option<String>,
    pub leaf_sha256: String,
    pub packages: BTreeMap<String, Vec<String>>,
}
// When present the signed field must be a string. JSON null is not a production receipt.
fn rehearsal_id<'de, D: serde::Deserializer<'de>>(de: D) -> Result<Option<String>, D::Error> {
    String::deserialize(de).map(Some)
}

impl Trust {
    pub fn matches_domain(&self) -> bool {
        self.rehearsal_id.as_deref() == option_env!("ATD_WINDOWS_REHEARSAL_MIRROR_ID")
    }

    pub fn accepts(
        &self,
        asset: &Asset,
        signer: &str,
        actual: &str,
        reconstructed: bool,
    ) -> Result<(), String> {
        self.accepts_in(
            asset,
            signer,
            actual,
            reconstructed,
            option_env!("ATD_WINDOWS_REHEARSAL_MIRROR_ID"),
        )
    }

    fn accepts_in(
        &self,
        asset: &Asset,
        signer: &str,
        actual: &str,
        reconstructed: bool,
        expected_domain: Option<&str>,
    ) -> Result<(), String> {
        asset.check()?;
        let feed = asset.sha256.to_ascii_lowercase();
        if self.rehearsal_id.as_deref() != expected_domain
            || self.version != asset.version
            || self.arch != ARCH
            || self.flavor != "release"
            || self.package_id != asset.package_id
            || !digest(signer)
            || signer != self.leaf_sha256
            || !digest(actual)
            || !self.packages.get(&asset.file_name).is_some_and(|hashes| {
                hashes.first() == Some(&feed) && hashes.iter().any(|s| s == actual)
            })
            || (actual != feed && !(reconstructed && asset.kind == "Full"))
        {
            return Err("The file does not match the catalog-authorized release, signer and package digest.".into());
        }
        Ok(())
    }
}
pub fn per_user_tool(exit: u32, stdout: &[u8]) -> Result<(), String> {
    if exit == 0
        && stdout.len() <= 128
        && std::str::from_utf8(stdout).is_ok_and(|s| s.trim() == "atd-velopack-per-user-v1")
    {
        return Ok(());
    }
    Err(format!(
        "The update tool does not confirm the required per-user policy (exit {exit})."
    ))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn per_user_probe_requires_exact_protocol_and_a_successful_exit() {
        let marker = b"atd-velopack-per-user-v1\r\n";
        assert!(per_user_tool(0, marker).is_ok());
        assert!(per_user_tool(1, marker).is_err());
        for stock in [
            b"".as_slice(),
            b"1.2.161",
            b"atd-velopack-per-user-v1\nother",
            &[0xff],
            &[b' '; 129],
        ] {
            assert!(per_user_tool(0, stock).is_err());
        }
    }
    #[test]
    fn versions_and_rc_order() {
        for bad in [
            "1",
            "1.2",
            "1.2.3.4",
            "01.2.3",
            "1.0.0-rc.0",
            "1.0.0-rc.21844",
            "1.0.0+code",
            "../1",
        ] {
            assert!(version(bad).is_err());
        }
        assert!(version("1.2.3-rc.1").unwrap() < version("1.2.3").unwrap());
    }
    #[test]
    fn stable_recovery_and_preview_feeds_obey_the_installed_channel() {
        assert!(!upgrade("1.2.3", "1.2.4-rc.1").unwrap());
        assert!(upgrade("1.2.3", "1.2.4").unwrap());
        assert!(upgrade("1.2.4-rc.1", "1.2.4-rc.2").unwrap());
        assert!(upgrade("1.2.4-rc.2", "1.2.4").unwrap());
        assert!(!upgrade("1.2.4", "1.2.4").unwrap());
    }

    fn asset() -> Asset {
        Asset {
            package_id: "Atd".into(),
            version: "1.2.3".into(),
            kind: "Full".into(),
            file_name: format!("Atd-1.2.3-win-{ARCH}-full.nupkg"),
            sha256: "ab".repeat(32),
            size: 100,
        }
    }
    #[test]
    fn paths_and_limit() {
        let mut a = asset();
        assert!(a.check().is_ok());
        assert_eq!(a.sidecar("cat"), format!("Atd-1.2.3-win-{ARCH}.cat"));
        a.size = LIMIT;
        assert!(a.check().is_err());
        a.size = 1;
        for bad in ["../other", "CON", "https://other.invalid", "other.nupkg"] {
            a.file_name = bad.into();
            assert!(a.check().is_err());
        }
    }
    #[test]
    fn current_catalog_must_bind_leaf_kind_and_both_full_representations() {
        let a = asset();
        let other = "cd".repeat(32);
        let signer = "de".repeat(32);
        let mut t = Trust {
            rehearsal_id: option_env!("ATD_WINDOWS_REHEARSAL_MIRROR_ID").map(str::to_owned),
            delta_base_version: None,
            version: a.version.clone(),
            arch: ARCH.into(),
            flavor: "release".into(),
            package_id: "Atd".into(),
            leaf_sha256: signer.clone(),
            packages: BTreeMap::from([(
                a.file_name.clone(),
                vec![a.sha256.clone(), other.clone()],
            )]),
        };
        assert!(t.delta_base_version.is_none());
        assert!(t.accepts(&a, &signer, &other, true).is_ok());
        assert!(t.accepts(&a, &signer, &other, false).is_err());
        assert!(t.accepts(&a, &other, &a.sha256, false).is_err());
        t.flavor = "dev".into();
        assert!(t.accepts(&a, &signer, &a.sha256, false).is_err());
    }

    #[test]
    fn signed_receipts_isolate_full_delta_and_reconstructed_packages_across_domains() {
        let mut a = asset();
        let signer = "de".repeat(32);
        let rebuilt = "ef".repeat(32);
        for kind in ["Full", "Delta"] {
            a.kind = kind.into();
            a.file_name = format!("Atd-1.2.3-win-{ARCH}-{}.nupkg", kind.to_ascii_lowercase());
            for signed in [None, Some("12-1"), Some("12-2")] {
                let mut document = serde_json::json!({
                    "version":a.version,"arch":ARCH,"flavor":"release","packageId":"Atd",
                    "leafSha256":signer,"packages": {a.file_name.clone():[a.sha256,rebuilt]}
                });
                if let Some(id) = signed {
                    document["rehearsalId"] = id.into();
                }
                let trust: Trust = serde_json::from_value(document.clone()).unwrap();
                assert_eq!(
                    trust.matches_domain(),
                    signed == option_env!("ATD_WINDOWS_REHEARSAL_MIRROR_ID")
                );
                for compiled in [None, Some("12-1"), Some("12-2")] {
                    assert_eq!(
                        trust
                            .accepts_in(&a, &signer, &a.sha256, false, compiled)
                            .is_ok(),
                        signed == compiled
                    );
                    assert_eq!(
                        trust
                            .accepts_in(&a, &signer, &rebuilt, true, compiled)
                            .is_ok(),
                        kind == "Full" && signed == compiled
                    );
                }
                document["rehearsalId"] = serde_json::Value::Null;
                assert!(serde_json::from_value::<Trust>(document).is_err());
            }
        }
    }
}
