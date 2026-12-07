use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    ffi::OsString,
    fs::{self, File},
    io::{self, Read, Write},
    os::windows::{ffi::OsStringExt, fs::MetadataExt},
    path::{Path, PathBuf},
};
use windows::{
    Win32::{
        Storage::FileSystem::{FILE_ATTRIBUTE_REPARSE_POINT, MOVEFILE_WRITE_THROUGH, MoveFileExW},
        System::Com::CoTaskMemFree,
        UI::Shell::{FOLDERID_LocalAppData, KF_FLAG_DEFAULT, SHGetKnownFolderPath},
    },
    core::HSTRING,
};

use super::super::{Profile, hello, identity, valid_id};

const MAX_RECORD: u64 = 16_384;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Recorded {
    version: u8,
    pub conn: String,
    pub installation: String,
    pub(super) pid: u32,
    pub(super) created: u64,
    image: PathBuf,
    vendor: String,
    publisher: String,
    stop_commitment: String,
    operation: String,
    kind: Kind,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Kind {
    Capture,
    Scroll,
}

impl Recorded {
    pub fn new(
        conn: &str,
        installation: &str,
        operation: &str,
        proof: &str,
        kind: Kind,
        profile: &Profile,
    ) -> Self {
        Self {
            version: 1,
            conn: conn.into(),
            installation: installation.into(),
            pid: profile.process.pid,
            created: profile.process.created,
            image: profile.process.path.clone(),
            vendor: profile.publisher.vendor.into(),
            publisher: profile.publisher.fingerprint.clone(),
            stop_commitment: format!("{:x}", Sha256::digest(proof.as_bytes())),
            operation: operation.into(),
            kind,
        }
    }

    fn valid(&self) -> bool {
        self.version == 1
            && valid_hex(&self.conn)
            && valid_id(&self.installation)
            && self.pid != 0
            && self.created != 0
            && self.image.is_absolute()
            && (1..=32).contains(&self.vendor.len())
            && valid_hex(&self.publisher)
            && valid_hex(&self.stop_commitment)
            && (1..=128).contains(&self.operation.len())
            && !self.operation.chars().any(char::is_control)
    }

    pub fn confirms(&self, proof: &str) -> bool {
        valid_hex(proof)
            && self.stop_commitment == format!("{:x}", Sha256::digest(proof.as_bytes()))
    }

    pub fn same_browser(&self, profile: &Profile) -> bool {
        self.pid == profile.process.pid
            && self.created == profile.process.created
            && identity::same_name(self.image.as_os_str(), profile.process.path.as_os_str())
            && self.vendor == profile.publisher.vendor
            && self.publisher == profile.publisher.fingerprint
    }
}

fn valid_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

#[derive(Clone, Default)]
pub(crate) struct Journal {
    own: Option<PathBuf>,
    foreign: Option<PathBuf>,
}

impl Journal {
    pub fn local() -> Self {
        let Ok(root) = known_local_app_data() else {
            return Self::default();
        };
        let other = if hello::FLAVOR == "dev" {
            "com.junerdd.ai"
        } else {
            "com.junerdd.ai.dev"
        };
        let pending = |id| root.join(id).join("ChromeCapture").join("pending.json");
        Self {
            own: Some(pending(hello::APP_ID)),
            foreign: Some(pending(other)),
        }
    }

    pub(super) fn pending(&self) -> io::Result<Vec<(Recorded, bool)>> {
        let mut records = Vec::new();
        if let Some(record) = self.read_path(self.path()?)? {
            records.push((record, false));
        }
        if let Some(path) = &self.foreign
            && let Some(record) = self.read_path(path)?
        {
            records.push((record, true));
        }
        Ok(records)
    }

    fn read_path(&self, path: &Path) -> io::Result<Option<Recorded>> {
        let parent = path.parent().ok_or_else(identity::denied)?;
        for directory in [parent.parent().ok_or_else(identity::denied)?, parent] {
            match fs::symlink_metadata(directory) {
                Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
                Err(e) => return Err(e),
                Ok(metadata) if metadata.is_dir() && plain(&metadata) => (),
                _ => return Err(identity::denied()),
            }
        }
        match fs::symlink_metadata(path) {
            Ok(metadata) if metadata.is_file() && plain(&metadata) => (),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e),
            _ => return Err(identity::denied()),
        }
        let mut bytes = Vec::new();
        File::open(path)?
            .take(MAX_RECORD + 1)
            .read_to_end(&mut bytes)?;
        let value: Recorded = serde_json::from_slice(&bytes)?;
        if bytes.len() as u64 > MAX_RECORD || !value.valid() {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(Some(value))
    }

    pub fn publish(&self, record: &Recorded) -> io::Result<()> {
        if !record.valid() || !self.pending()?.is_empty() {
            return Err(identity::denied());
        }
        let path = self.path()?;
        let parent = path.parent().ok_or_else(identity::denied)?;
        fs::create_dir_all(parent)?;
        if !self.pending()?.is_empty() {
            return Err(identity::denied());
        }
        let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
        let bytes = serde_json::to_vec(record)?;
        if bytes.len() as u64 > MAX_RECORD {
            return Err(io::ErrorKind::InvalidData.into());
        }
        temporary.write_all(&bytes)?;
        temporary.as_file().sync_all()?;
        let temporary = temporary.into_temp_path();
        // SAFETY: Both paths refer to the same validated local directory and remain live. A
        // competing pending record cannot be overwritten. The rename is flushed before dispatch.
        unsafe {
            MoveFileExW(
                &HSTRING::from(temporary.as_os_str()),
                &HSTRING::from(path.as_os_str()),
                MOVEFILE_WRITE_THROUGH,
            )
        }
        .map_err(identity::io_error)
    }

    pub fn clear(&self, record: &Recorded) -> io::Result<()> {
        self.clear_at(self.path()?, record)
    }

    pub(super) fn clear_foreign(&self, record: &Recorded) -> io::Result<()> {
        self.clear_at(
            self.foreign.as_deref().ok_or_else(identity::denied)?,
            record,
        )
    }

    fn clear_at(&self, path: &Path, record: &Recorded) -> io::Result<()> {
        match self.read_path(path)? {
            Some(current) if current == *record => fs::remove_file(path),
            None => Ok(()),
            Some(_) => Err(identity::denied()),
        }
    }

    fn path(&self) -> io::Result<&Path> {
        self.own.as_deref().ok_or_else(identity::denied)
    }

    #[cfg(test)]
    pub fn read(&self) -> io::Result<Option<Recorded>> {
        self.read_path(self.path()?)
    }

    #[cfg(test)]
    pub fn at(own: PathBuf) -> Self {
        Self {
            own: Some(own),
            foreign: None,
        }
    }

    #[cfg(test)]
    pub(super) fn at_pair(own: PathBuf, foreign: PathBuf) -> Self {
        Self {
            own: Some(own),
            foreign: Some(foreign),
        }
    }
}

fn plain(metadata: &fs::Metadata) -> bool {
    metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 == 0
}

fn known_local_app_data() -> io::Result<PathBuf> {
    // SAFETY: The shell allocates a terminated Unicode path valid until CoTaskMemFree.
    unsafe {
        let path = SHGetKnownFolderPath(&FOLDERID_LocalAppData, KF_FLAG_DEFAULT, None)
            .map_err(identity::io_error)?;
        if path.is_null() {
            return Err(identity::denied());
        }
        let value = PathBuf::from(OsString::from_wide(path.as_wide()));
        CoTaskMemFree(Some(path.as_ptr().cast()));
        if !value.is_absolute() {
            return Err(identity::denied());
        }
        Ok(value)
    }
}
