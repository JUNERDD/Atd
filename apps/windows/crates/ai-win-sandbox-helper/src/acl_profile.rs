use super::journal;
use crate::{
    acl_lock::Lock,
    acl_object::sid_text,
    appcontainer::random_id,
    capsule::is_id,
    native::{status, wide},
    policy::invalid,
};
use serde::{Deserialize, Serialize};
use std::{
    ffi::OsStr,
    fs::File,
    io,
    path::{Path, PathBuf},
    ptr,
};
use windows_sys::Win32::{
    Foundation::{ERROR_ALREADY_EXISTS, ERROR_SHARING_VIOLATION, HANDLE},
    Security::{
        FreeSid,
        Isolation::{
            CreateAppContainerProfile, DeleteAppContainerProfile,
            DeriveAppContainerSidFromAppContainerName,
        },
        PSID,
    },
    System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_SZ, RegGetValueW},
};

#[derive(Serialize, Deserialize)]
struct Reservation {
    nonce: String,
}

pub(crate) struct Profile {
    base: PathBuf,
    lease: Option<File>,
    finished: bool,
}

impl Profile {
    pub(crate) fn record_worker(&self, process: HANDLE) -> io::Result<()> {
        journal::record_worker(&self.base, process)
    }

    pub(crate) fn create() -> io::Result<(Self, PSID)> {
        let _transaction = Lock::acquire("tree", None)?;
        let (directory, _pin) = journal::directory()?;
        let id = random_id()?;
        let base = directory.join(format!("profile-{id}"));
        let lease = journal::lease(&base)?;
        let reservation = Reservation {
            nonce: random_id()?,
        };
        let intent = base.with_extension("profile");
        journal::publish(&intent, &reservation)?;
        let name = profile_name(&id);
        let sid = match create(&name, &reservation) {
            Ok(sid) => sid,
            Err(code) => {
                // A pre-existing profile never belongs to this run.
                journal::remove(&intent)?;
                drop(lease);
                journal::remove(&base.with_extension("lease"))?;
                return Err(hresult("CreateAppContainerProfile", code));
            }
        };
        let profile = Self {
            base: base.clone(),
            lease: Some(lease),
            finished: false,
        };
        if let Err(error) = journal::publish(&base.with_extension("owned"), &reservation.nonce) {
            // SAFETY: CreateAppContainerProfile returned this new SID.
            unsafe { FreeSid(sid) };
            return Err(error);
        }
        Ok((profile, sid))
    }
}

impl Profile {
    pub(crate) fn release(&mut self) -> io::Result<()> {
        if self.finished {
            return Ok(());
        }
        let _transaction = Lock::acquire("tree", None)?;
        let (_directory, _pin) = journal::directory()?;
        drop(self.lease.take());
        let intent = self.base.with_extension("profile");
        if intent.try_exists()? {
            recover_entry(intent, true)?;
        }
        self.finished = true;
        Ok(())
    }
}

impl Drop for Profile {
    fn drop(&mut self) {
        if let Err(error) = self.release() {
            eprintln!("atd-sandbox-helper: sandbox profile recovery: {error}");
        }
    }
}

fn profile_name(id: &str) -> Vec<u16> {
    wide(format!("Atd.Sandbox.{id}"))
}

fn display_name(reservation: &Reservation) -> Vec<u16> {
    wide(format!("Atd temporary sandbox {}", reservation.nonce))
}

fn hresult(api: &str, code: i32) -> io::Error {
    io::Error::other(format!("{api} failed: {code:#010x}"))
}

fn already_exists() -> i32 {
    (0x8007_0000 | ERROR_ALREADY_EXISTS) as i32
}

fn create(name: &[u16], reservation: &Reservation) -> Result<PSID, i32> {
    let label = display_name(reservation);
    let mut sid = ptr::null_mut();
    // SAFETY: The three UTF-16 strings are terminated; Windows allocates the output SID.
    let code = unsafe {
        CreateAppContainerProfile(
            name.as_ptr(),
            label.as_ptr(),
            label.as_ptr(),
            ptr::null(),
            0,
            &mut sid,
        )
    };
    if code != 0 { Err(code) } else { Ok(sid) }
}

// Only used to resolve an interrupted CreateAppContainerProfile before its success receipt was
// written. Query the one derived SID in the creating user's mapping and require its independent
// creation nonce. Unavailable mapping data retains the intent for retry.
fn matches_creation(name: &[u16], reservation: &Reservation) -> io::Result<bool> {
    let mut sid = ptr::null_mut();
    // SAFETY: name is terminated; Windows allocates the derived SID on success.
    let code = unsafe { DeriveAppContainerSidFromAppContainerName(name.as_ptr(), &mut sid) };
    if code != 0 {
        return Err(hresult("DeriveAppContainerSidFromAppContainerName", code));
    }
    let text = sid_text(sid);
    // SAFETY: DeriveAppContainerSidFromAppContainerName returned this SID.
    unsafe { FreeSid(sid) };
    let key = wide(format!(
        r"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppContainer\Mappings\{}",
        text?
    ));
    let mut actual = [0u16; 512];
    let mut size = size_of_val(&actual) as u32;
    // SAFETY: All strings are terminated and the aligned output buffer has size bytes.
    status(unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            wide("DisplayName").as_ptr(),
            RRF_RT_REG_SZ,
            ptr::null_mut(),
            actual.as_mut_ptr().cast(),
            &mut size,
        )
    })?;
    Ok(actual.get(..size as usize / 2) == Some(display_name(reservation).as_slice()))
}

fn restore(
    base: &Path,
    name: &[u16],
    reservation: &Reservation,
    live_creator: bool,
) -> io::Result<()> {
    let receipt = base.with_extension("owned");
    let succeeded = match journal::read_record(&receipt) {
        Ok(receipt) => {
            if serde_json::from_reader::<_, String>(receipt)? != reservation.nonce {
                return Err(invalid("invalid AppContainer creation receipt"));
            }
            true
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => false,
        Err(error) => return Err(error),
    };
    let owned = if succeeded && live_creator {
        true
    } else {
        // A crash may have interrupted Create, or completed Delete just before record removal.
        // Probe the exact reserved name and verify any existing registration has our own nonce.
        match create(name, reservation) {
            Ok(sid) => {
                // SAFETY: The probe just created this profile and returned the SID.
                unsafe { FreeSid(sid) };
                true
            }
            Err(code) if code == already_exists() => matches_creation(name, reservation)?,
            Err(code) => return Err(hresult("recover CreateAppContainerProfile", code)),
        }
    };
    if owned {
        // SAFETY: The exact name belongs to this authenticated, inactive creation record.
        let code = unsafe { DeleteAppContainerProfile(name.as_ptr()) };
        if code != 0 {
            return Err(hresult("DeleteAppContainerProfile", code));
        }
    }
    journal::remove(&base.with_extension("profile"))?;
    journal::remove(&receipt)?;
    journal::remove(&base.with_extension("worker"))
}

pub(super) fn recover(directory: &Path) -> io::Result<()> {
    // Each record carries the exact PID/creation time needed for independent profile cleanup.
    journal::for_records(directory, "profile", |path| recover_entry(path, false))
}

fn recover_entry(path: PathBuf, live_creator: bool) -> io::Result<()> {
    let id = path
        .file_stem()
        .and_then(OsStr::to_str)
        .and_then(|name| name.strip_prefix("profile-"))
        .filter(|id| is_id(id))
        .ok_or_else(|| invalid("invalid AppContainer reservation ID"))?;
    let base: PathBuf = path.with_extension("");
    let lease = match journal::lease(&base) {
        Ok(lease) => lease,
        Err(error) if error.raw_os_error() == Some(ERROR_SHARING_VIOLATION as i32) => {
            return Ok(());
        }
        Err(error) => return Err(error),
    };
    let reservation: Reservation = serde_json::from_reader(journal::read_record(&path)?)?;
    if !is_id(&reservation.nonce) {
        return Err(invalid("invalid AppContainer creation nonce"));
    }
    journal::wait_for_worker(&base)?;
    restore(&base, &profile_name(id), &reservation, live_creator)?;
    drop(lease);
    journal::remove(&base.with_extension("lease"))
}

#[cfg(test)]
#[path = "acl_profile_tests.rs"]
mod tests;
