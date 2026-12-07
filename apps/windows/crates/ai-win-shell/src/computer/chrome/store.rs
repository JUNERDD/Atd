use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{self, Read},
    path::{Path, PathBuf},
};
use windows::Win32::Security::Cryptography::{BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom};

use super::{BrowserIdentity, extension_mirror::replace_file, identity};

pub struct Store {
    root: PathBuf,
    contents: Contents,
}

#[derive(Clone, Default, Deserialize, Serialize)]
struct Contents {
    records: BTreeMap<String, Pairing>,
    publishers: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Pairing {
    digest: [u8; 32],
    pub browser: String,
    pub last_seen: String,
}

impl Pairing {
    pub fn accepts(&self, browser: &str, secret: &str) -> bool {
        if self.browser != browser || secret.len() != 64 {
            return false;
        }
        let digest = Sha256::digest(secret.as_bytes());
        digest
            .iter()
            .zip(self.digest)
            .fold(0, |diff, (x, y)| diff | (x ^ y))
            == 0
    }
}

impl Store {
    pub fn load() -> io::Result<Self> {
        let root = crate::lifecycle::data_dir()
            .map_err(io::Error::other)?
            .join("chrome-channel");
        Self::at(root)
    }

    pub(super) fn at(root: PathBuf) -> io::Result<Self> {
        Ok(Self {
            contents: read(&root.join("channel.json"))?,
            root,
        })
    }

    pub fn permits_pairing(&self, browser: &BrowserIdentity) -> bool {
        self.publisher(browser.vendor)
            .is_none_or(|pin| pin == browser.fingerprint)
    }

    pub fn trusted(&self, browser: &BrowserIdentity) -> bool {
        self.publisher(browser.vendor) == Some(browser.fingerprint.as_str())
    }

    pub fn trust_selected(&mut self, browser: &BrowserIdentity) -> io::Result<()> {
        if !self.permits_pairing(browser) {
            return Err(identity::denied());
        }
        if !self.trusted(browser) {
            let mut updated = self.contents.clone();
            updated
                .publishers
                .insert(browser.vendor.into(), browser.fingerprint.clone());
            self.save(updated)?;
        }
        Ok(())
    }

    pub fn publisher(&self, vendor: &str) -> Option<&str> {
        self.contents.publishers.get(vendor).map(String::as_str)
    }

    pub fn rotate(&mut self, browser: &BrowserIdentity, expected: &str) -> io::Result<()> {
        if self.publisher(browser.vendor) != Some(expected) || browser.fingerprint == expected {
            return Err(identity::denied());
        }
        let mut updated = self.contents.clone();
        updated
            .publishers
            .insert(browser.vendor.to_owned(), browser.fingerprint.clone());
        updated
            .records
            .retain(|_, record| record.browser != browser.label);
        self.save(updated)
    }

    pub fn entries(&self) -> &BTreeMap<String, Pairing> {
        &self.contents.records
    }

    pub fn pair(
        &mut self,
        install: &str,
        browser: &BrowserIdentity,
        now: String,
    ) -> io::Result<String> {
        if !self.permits_pairing(browser) {
            return Err(identity::denied());
        }
        if self.contents.records.len() >= 32 && !self.contents.records.contains_key(install) {
            return Err(io::ErrorKind::StorageFull.into());
        }
        let secret = random_hex()?;
        let mut updated = self.contents.clone();
        updated
            .publishers
            .insert(browser.vendor.to_owned(), browser.fingerprint.clone());
        updated.records.insert(
            install.to_owned(),
            Pairing {
                digest: Sha256::digest(secret.as_bytes()).into(),
                browser: browser.label.to_owned(),
                last_seen: now,
            },
        );
        self.save(updated)?;
        Ok(secret)
    }

    pub fn touch(&mut self, install: &str, now: String) -> io::Result<()> {
        let mut records = self.contents.records.clone();
        let record = records.get_mut(install).ok_or(io::ErrorKind::NotFound)?;
        record.last_seen = now;
        self.replace_pairings(records)
    }

    pub fn disconnect(&mut self, install: &str) -> io::Result<()> {
        let mut records = self.contents.records.clone();
        if records.remove(install).is_some() {
            self.replace_pairings(records)?;
        }
        Ok(())
    }

    fn replace_pairings(&mut self, records: BTreeMap<String, Pairing>) -> io::Result<()> {
        self.save(Contents {
            records,
            publishers: self.contents.publishers.clone(),
        })
    }

    fn save(&mut self, contents: Contents) -> io::Result<()> {
        replace_file(
            &self.root.join("channel.json"),
            &serde_json::to_vec(&contents)?,
        )?;
        self.contents = contents;
        Ok(())
    }
}

fn read(path: &Path) -> io::Result<Contents> {
    match File::open(path) {
        Ok(file) => {
            let mut bytes = Vec::new();
            file.take(65_537).read_to_end(&mut bytes)?;
            if bytes.len() > 65_536 {
                return Err(io::ErrorKind::InvalidData.into());
            }
            Ok(serde_json::from_slice(&bytes)?)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Contents::default()),
        Err(e) => Err(e),
    }
}

pub fn random_hex() -> io::Result<String> {
    let mut bytes = [0u8; 32];
    // SAFETY: The API fills the fixed-size writable array using the system RNG.
    unsafe { BCryptGenRandom(None, &mut bytes, BCRYPT_USE_SYSTEM_PREFERRED_RNG) }
        .ok()
        .map_err(identity::io_error)?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rotation_is_explicit_and_revokes_browser_pairings_atomically() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Store::at(dir.path().to_owned()).unwrap();
        let mut browser = BrowserIdentity {
            vendor: "chrome",
            label: "Google Chrome",
            fingerprint: "a".repeat(64),
        };
        assert!(store.permits_pairing(&browser));
        assert_eq!(store.publisher(browser.vendor), None);
        let first = browser.clone();
        browser.fingerprint = "c".repeat(64);
        assert!(store.permits_pairing(&browser));
        let secret = store.pair("sample", &browser, String::new()).unwrap();
        assert!(!store.permits_pairing(&first));
        let old = browser.clone();
        browser.fingerprint = "b".repeat(64);
        assert!(!store.permits_pairing(&browser));
        assert!(store.entries()["sample"].accepts(browser.label, &secret));
        assert!(store.rotate(&browser, "wrong").is_err());
        store.rotate(&browser, &old.fingerprint).unwrap();
        let mut restored = Store::at(dir.path().to_owned()).unwrap();
        assert!(restored.trusted(&browser));
        assert!(!restored.permits_pairing(&old));
        assert!(restored.pair("other", &old, String::new()).is_err());
        assert!(restored.entries().is_empty());
    }
}
