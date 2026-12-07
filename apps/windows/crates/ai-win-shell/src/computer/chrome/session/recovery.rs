use ai_win_core::capabilities::arbiter::{DeviceArbiter, DeviceResource, Lease};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    ffi::OsString,
    fs::{self, File},
    io::{self, Read, Write},
    os::windows::{ffi::OsStringExt, fs::MetadataExt, io::AsRawHandle},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Foundation::{ERROR_INVALID_PARAMETER, FILETIME, HANDLE, WAIT_OBJECT_0},
        Storage::FileSystem::{FILE_ATTRIBUTE_REPARSE_POINT, MOVEFILE_WRITE_THROUGH, MoveFileExW},
        System::{
            Com::CoTaskMemFree,
            Threading::{
                GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
                PROCESS_SYNCHRONIZE, WaitForSingleObject,
            },
        },
        UI::Shell::{FOLDERID_LocalAppData, KF_FLAG_DEFAULT, SHGetKnownFolderPath},
    },
    core::HSTRING,
};

use super::super::native_host::hello;
use super::{Profile, identity, valid_id};

const CLOSE_RETRY: Duration = Duration::from_millis(500);
const MAX_RECORD: u64 = 16_384;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Recorded {
    version: u8,
    pub conn: String,
    pub installation: String,
    pid: u32,
    created: u64,
    image: PathBuf,
    vendor: String,
    publisher: String,
    stop_commitment: String,
    operation: String,
    kind: Kind,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Kind {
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
pub(super) struct Journal(Option<PathBuf>);

impl Journal {
    pub fn local() -> Self {
        Self(known_local_app_data().ok().map(|path| {
            path.join(hello::APP_ID)
                .join("ChromeCapture")
                .join("pending.json")
        }))
    }

    pub fn read(&self) -> io::Result<Option<Recorded>> {
        let path = self.path()?;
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
        if !record.valid() || self.read()?.is_some() {
            return Err(identity::denied());
        }
        let path = self.path()?;
        let parent = path.parent().ok_or_else(identity::denied)?;
        fs::create_dir_all(parent)?;
        if self.read()?.is_some() {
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
        match self.read()? {
            Some(current) if current == *record => fs::remove_file(self.path()?),
            None => Ok(()),
            Some(_) => Err(identity::denied()),
        }
    }

    fn path(&self) -> io::Result<&Path> {
        self.0.as_deref().ok_or_else(identity::denied)
    }

    #[cfg(test)]
    pub(super) fn at(path: PathBuf) -> Self {
        Self(Some(path))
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

pub(super) struct Recovery {
    record: Option<Recorded>,
    _lease: Lease,
    close_at: Option<Instant>,
    checked_at: Option<Instant>,
    terminal: bool,
}

impl Recovery {
    pub fn open(journal: &Journal, devices: &DeviceArbiter) -> Result<Option<Self>, String> {
        let record = match journal.read() {
            Ok(None) => return Ok(None),
            Ok(Some(record)) => Some(record),
            // Corrupt or inaccessible storage might conceal a dispatched capture. It is not
            // equivalent to a missing record. Hold the capture lease, leaving the shell running.
            Err(_) => None,
        };
        let lease = devices
            .claim(&[DeviceResource::ScreenCapture])
            .map_err(str::to_owned)?;
        Ok(Some(Self {
            record,
            _lease: lease,
            close_at: None,
            checked_at: None,
            terminal: false,
        }))
    }

    pub fn poll(&mut self, journal: &Journal, profiles: &BTreeMap<String, Profile>) -> bool {
        let Some(record) = &self.record else {
            return false;
        };
        if !self.terminal
            && self
                .checked_at
                .is_none_or(|prior| prior.elapsed() >= CLOSE_RETRY)
        {
            self.checked_at = Some(Instant::now());
            self.terminal = confirmed_exit(record);
        }
        if self.terminal {
            return journal.clear(record).is_ok();
        }
        if self
            .close_at
            .is_none_or(|prior| prior.elapsed() >= CLOSE_RETRY)
            && let Some(profile) = profiles
                .get(&record.installation)
                .filter(|p| p.capture_supported && p.paired && record.same_browser(p))
        {
            let _ = profile
                .tx
                .try_send(json!({"v":1,"t":"cdp.close","conn":record.conn}));
            self.close_at = Some(Instant::now());
        }
        false
    }

    pub fn receipt(
        &mut self,
        conn: &str,
        installation: &str,
        profile: &Profile,
        proof: &str,
    ) -> bool {
        let matched = self.record.as_ref().is_some_and(|record| {
            record.conn == conn
                && record.installation == installation
                && record.same_browser(profile)
                && record.confirms(proof)
        });
        // An authenticated, original installation can replay the unguessable terminal nonce
        // after a re-pair. This grants no permission to dispatch or receive pixels.
        if matched {
            self.terminal = true;
        }
        matched
    }
}

fn confirmed_exit(record: &Recorded) -> bool {
    // SAFETY: Query and synchronization rights cannot operate the browser. Only a missing PID,
    // a different creation time for that PID, or a signaled original process is exit evidence.
    unsafe {
        let process = match OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            false,
            record.pid,
        ) {
            Ok(raw) => match identity::own(raw) {
                Ok(process) => process,
                Err(_) => return false,
            },
            Err(e) => return e.code() == ERROR_INVALID_PARAMETER.to_hresult(),
        };
        let handle = HANDLE(process.as_raw_handle());
        let mut created = FILETIME::default();
        let mut exited = FILETIME::default();
        let mut kernel = FILETIME::default();
        let mut user = FILETIME::default();
        if GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user).is_err() {
            return false;
        }
        let start = (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
        start != 0 && (start != record.created || WaitForSingleObject(handle, 0) == WAIT_OBJECT_0)
    }
}
