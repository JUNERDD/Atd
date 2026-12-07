mod journal;
#[cfg(test)]
mod tests;

use ai_win_core::capabilities::arbiter::{DeviceArbiter, DeviceResource, Lease};
use serde_json::json;
use std::{
    collections::BTreeMap,
    os::windows::io::AsRawHandle,
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::{ERROR_INVALID_PARAMETER, FILETIME, HANDLE, WAIT_OBJECT_0},
    System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
        WaitForSingleObject,
    },
};

pub(super) use journal::{Journal, Kind, Recorded};

use super::{Channel, Profile, identity};

const CLOSE_RETRY: Duration = Duration::from_millis(500);

impl Channel {
    pub(crate) fn reload_capture_recovery(&self) -> Result<(), String> {
        self.inner
            .lock()
            .map_err(|_| "The capture recovery state is unavailable")?
            .runs
            .captures
            .reload_recovery(&self.devices)
    }
}

pub(super) struct Recovery {
    // None represents unavailable storage. It keeps the lease while an unrecorded action
    // could still be outstanding.
    pending: Option<Vec<Pending>>,
    _lease: Lease,
}

struct Pending {
    record: Recorded,
    foreign: bool,
    close_at: Option<Instant>,
    checked_at: Option<Instant>,
    terminal: bool,
}

impl Recovery {
    pub fn open(journal: &Journal, devices: &DeviceArbiter) -> Result<Option<Self>, String> {
        let pending = journal.pending().ok();
        if pending.as_ref().is_some_and(Vec::is_empty) {
            return Ok(None);
        }
        let lease = devices
            .claim(&[DeviceResource::ScreenCapture])
            .map_err(str::to_owned)?;
        Ok(Some(Self {
            pending: pending.map(|records| records.into_iter().map(Pending::new).collect()),
            _lease: lease,
        }))
    }

    pub fn reload(&mut self, journal: &Journal) {
        let Some(pending) = &mut self.pending else {
            return;
        };
        let Ok(records) = journal.pending() else {
            self.pending = None;
            return;
        };
        for record in records {
            if !pending
                .iter()
                .any(|old| old.record == record.0 && old.foreign == record.1)
            {
                pending.push(Pending::new(record));
            }
        }
    }

    pub fn poll(&mut self, journal: &Journal, profiles: &BTreeMap<String, Profile>) -> bool {
        let Some(pending) = &mut self.pending else {
            return false;
        };
        pending.retain_mut(|entry| !entry.poll(journal, profiles));
        pending.is_empty()
    }

    pub fn receipt(
        &mut self,
        conn: &str,
        installation: &str,
        profile: &Profile,
        proof: &str,
    ) -> bool {
        let Some(entries) = &mut self.pending else {
            return false;
        };
        let Some(entry) = entries.iter_mut().find(|entry| {
            !entry.foreign
                && entry.record.conn == conn
                && entry.record.installation == installation
                && entry.record.same_browser(profile)
                && entry.record.confirms(proof)
        }) else {
            return false;
        };
        // An authenticated installation in the original edition can replay its terminal nonce.
        // This grants no permission to dispatch or receive pixels.
        entry.terminal = true;
        true
    }
}

impl Pending {
    fn new((record, foreign): (Recorded, bool)) -> Self {
        Self {
            record,
            foreign,
            close_at: None,
            checked_at: None,
            terminal: false,
        }
    }

    fn poll(&mut self, journal: &Journal, profiles: &BTreeMap<String, Profile>) -> bool {
        if !self.terminal
            && self
                .checked_at
                .is_none_or(|prior| prior.elapsed() >= CLOSE_RETRY)
        {
            self.checked_at = Some(Instant::now());
            self.terminal = confirmed_exit(&self.record);
        }
        if self.terminal {
            let cleared = if self.foreign {
                journal.clear_foreign(&self.record)
            } else {
                journal.clear(&self.record)
            };
            return cleared.is_ok();
        }
        if !self.foreign
            && self
                .close_at
                .is_none_or(|prior| prior.elapsed() >= CLOSE_RETRY)
            && let Some(profile) = profiles
                .get(&self.record.installation)
                .filter(|p| p.capture_supported && p.paired && self.record.same_browser(p))
        {
            let _ = profile
                .tx
                .try_send(json!({"v":1,"t":"cdp.close","conn":self.record.conn}));
            self.close_at = Some(Instant::now());
        }
        false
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
