use ai_win_platform::{identity::current_sid, pipe::OwnerSecurityAttributes};
use sha2::{Digest, Sha256};
use std::{
    os::windows::io::{FromRawHandle, OwnedHandle},
    thread,
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Foundation::{ERROR_ALREADY_EXISTS, ERROR_FILE_NOT_FOUND, GetLastError},
        System::Threading::{CreateMutexW, OpenMutexW, SYNCHRONIZATION_SYNCHRONIZE},
    },
    core::HSTRING,
};

#[derive(Debug)]
pub struct InstanceIdentity {
    pub sid: String,
    pub pipe: String,
    pub mutex: &'static str,
}

impl InstanceIdentity {
    pub fn current() -> Result<Self, String> {
        let sid = current_sid().map_err(|e| e.to_string())?;
        let hash = format!("{:x}", Sha256::digest(sid.as_bytes()));
        let (flavor, mutex) = if cfg!(debug_assertions) {
            ("dev", r"Local\com.junerdd.ai.dev.instance")
        } else {
            ("release", r"Local\com.junerdd.ai.instance")
        };
        let pipe = format!(r"\\.\pipe\atd-shell-{flavor}-{}", &hash[..24]);
        Ok(Self { sid, pipe, mutex })
    }
}

fn identity() -> Result<(String, String), String> {
    let sid = InstanceIdentity::current()?.sid;
    let flavor = if cfg!(debug_assertions) {
        "Debug"
    } else {
        "Release"
    };
    Ok((format!(r"Global\Atd.InstallTransition.{flavor}.{sid}"), sid))
}

fn presence_name(sid: &str) -> String {
    let flavor = if cfg!(debug_assertions) {
        "Debug"
    } else {
        "Release"
    };
    format!(r"Global\Atd.ShellSession.{flavor}.{sid}")
}
pub fn claim_shell() -> Result<OwnedHandle, String> {
    let (gate, sid) = identity()?;
    let session = create(&presence_name(&sid), &sid)?;
    admit_for(&gate, false)?;
    Ok(session)
}
pub fn require_shell_exit() -> Result<(), String> {
    let identity = InstanceIdentity::current()?;
    if active(identity.mutex)? || active(&presence_name(&identity.sid))? {
        return Err("Quit Atd before running the installer.".into());
    }
    Ok(())
}

pub fn begin() -> Result<OwnedHandle, String> {
    let (name, sid) = identity()?;
    create(&name, &sid)
}
fn create(name: &str, sid: &str) -> Result<OwnedHandle, String> {
    let security = OwnerSecurityAttributes::for_sid(sid).map_err(|e| e.to_string())?;
    let name = HSTRING::from(name);
    // SAFETY: The DACL applies only to this user's newly created object, whose lifetime
    // is the union of the explicit handles held by the shell and actual SDK consumer.
    unsafe {
        let result = CreateMutexW(Some(security.attributes()), false, &name);
        let exists = GetLastError() == ERROR_ALREADY_EXISTS;
        let handle = OwnedHandle::from_raw_handle(result.map_err(|e| e.to_string())?.0);
        if exists {
            return Err("An Atd installation change is already in progress.".into());
        }
        Ok(handle)
    }
}
fn active(name: &str) -> Result<bool, String> {
    // SAFETY: Lookup never creates or owns the mutex and closes its probe handle at once.
    unsafe {
        match OpenMutexW(SYNCHRONIZATION_SYNCHRONIZE, false, &HSTRING::from(name)) {
            Ok(h) => {
                drop(OwnedHandle::from_raw_handle(h.0));
                Ok(true)
            }
            Err(e) if e.code() == ERROR_FILE_NOT_FOUND.to_hresult() => Ok(false),
            Err(e) => Err(e.to_string()),
        }
    }
}
pub(super) fn in_progress() -> Result<bool, String> {
    active(&identity()?.0)
}

pub fn admit(wait_for_installer: bool) -> Result<(), String> {
    let (name, _) = identity()?;
    admit_for(&name, wait_for_installer)
}
fn admit_for(name: &str, wait_for_installer: bool) -> Result<(), String> {
    let until = Instant::now() + Duration::from_secs(90);
    while active(name)? {
        if !wait_for_installer || Instant::now() >= until {
            return Err("Atd installation is changing. Retry after it finishes.".into());
        }
        thread::sleep(Duration::from_millis(75));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transition_blocks_startup_until_last_holder_exits_and_abort_releases_admission() {
        let sid = InstanceIdentity::current().unwrap().sid;
        let name = format!(
            r"Local\Atd.TransitionFixture.{}.{:?}",
            std::process::id(),
            std::thread::current().id()
        );
        assert!(admit_for(&name, false).is_ok());
        let origin = create(&name, &sid).unwrap();
        let consumer = origin.try_clone().unwrap();
        drop(origin);
        assert!(create(&name, &sid).is_err());
        assert!(admit_for(&name, false).is_err());
        drop(consumer);
        assert!(admit_for(&name, false).is_ok());
        drop(create(&name, &sid).unwrap());
        assert!(admit_for(&name, false).is_ok());
    }
}
