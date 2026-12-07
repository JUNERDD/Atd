use super::super::super::read_capture::ReadLease;
use ai_win_core::capabilities::arbiter::DeviceArbiter;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    io,
    sync::{Arc, mpsc},
    time::{Duration, Instant},
};
use tokio::sync::oneshot;

use super::{
    Channel, Inner, Link, Profile,
    identity::HeldProcess,
    recovery::{Journal, Recorded, Recovery},
};

const CLOSE_RETRY: Duration = Duration::from_millis(500);

#[derive(Default)]
pub(super) struct Captures {
    live: BTreeMap<String, Capture>,
    journal: Journal,
    recovery: Option<Recovery>,
    waiting_for_recovery_lease: bool,
}

pub(super) struct Capture {
    pub run: String,
    pub operation: String,
    pub install: String,
    connection: String,
    process: Arc<HeldProcess>,
    _lease: ReadLease,
    response: Option<oneshot::Sender<Value>>,
    dispatched: bool,
    record: Option<Recorded>,
    terminal: bool,
    storage_fault: bool,
    scroll: bool,
    close_at: Option<Instant>,
}

impl Capture {
    pub fn new(
        run: String,
        operation: String,
        install: String,
        connection: String,
        process: Arc<HeldProcess>,
        lease: impl Into<ReadLease>,
        response: oneshot::Sender<Value>,
    ) -> Self {
        Self {
            run,
            operation,
            install,
            connection,
            process,
            _lease: lease.into(),
            response: Some(response),
            dispatched: false,
            record: None,
            terminal: false,
            storage_fault: false,
            scroll: false,
            close_at: None,
        }
    }

    pub fn scrolling(mut self) -> Self {
        self.scroll = true;
        self
    }

    fn owned_by(&self, profile: &Profile) -> bool {
        self.process.is_same_process(&profile.process)
            && (profile.id == self.connection || profile.paired)
    }

    fn clearable(&self, journal: &Journal) -> bool {
        !self.storage_fault
            && self
                .record
                .as_ref()
                .is_none_or(|record| journal.clear(record).is_ok())
    }

    fn cancel(&mut self) -> bool {
        self.response.take();
        self.record.is_some() || self.storage_fault
    }
}

impl Captures {
    pub fn open(journal: Journal, devices: &DeviceArbiter) -> Self {
        let mut captures = Self {
            journal,
            ..Self::default()
        };
        // Another device owner can release independently after the shell starts. Defer the
        // claim and let the coordinator retry it before admitting device operations.
        let _ = captures.reload_recovery(devices);
        captures
    }

    pub(super) fn reload_recovery(&mut self, devices: &DeviceArbiter) -> Result<(), String> {
        if self.live.is_empty() {
            if let Some(recovery) = &mut self.recovery {
                recovery.reload(&self.journal);
            } else {
                self.waiting_for_recovery_lease = true;
                self.recovery = Recovery::open(&self.journal, devices)?;
                self.waiting_for_recovery_lease = false;
            }
        }
        Ok(())
    }

    pub(super) fn allows_page(&self) -> bool {
        !self.waiting_for_recovery_lease && self.recovery.is_none()
    }

    pub(super) fn allows_context_read(&self) -> bool {
        self.allows_page() && self.live.is_empty()
    }
    pub fn awaits_link(&self, link: &str) -> bool {
        self.live
            .values()
            .any(|capture| capture.dispatched && capture.connection == link)
    }

    pub fn insert(&mut self, id: String, capture: Capture) {
        self.live.insert(id, capture);
    }

    pub fn cancel_where(&mut self, matches: impl Fn(&Capture) -> bool) {
        // A queued backend command remains in Chrome's custody after cancellation. Preserve the
        // lease and the original kernel process handle independently of all reply/transport state.
        self.live
            .retain(|_, capture| !matches(capture) || capture.cancel());
    }

    pub fn dispatch(
        &mut self,
        id: &str,
        tx: &mpsc::SyncSender<Value>,
        frames: [Value; 2],
        record: Recorded,
    ) -> io::Result<()> {
        if !self.allows_page() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let capture = self
            .live
            .get_mut(id)
            .filter(|capture| capture.response.is_some())
            .ok_or(io::ErrorKind::Interrupted)?;
        if record.conn != id || record.installation != capture.install {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        if let Err(error) = self.journal.publish(&record) {
            capture.storage_fault = true;
            capture.response.take();
            return Err(error);
        }
        capture.record = Some(record);
        let [open, command] = frames;
        if tx.try_send(open).is_err() || tx.try_send(command).is_err() {
            let _ = tx.try_send(json!({"v":1,"t":"cdp.close","conn":id}));
            // The command never entered the transport. This process can settle the record safely.
            self.complete(id);
            return Err(io::ErrorKind::ConnectionAborted.into());
        }
        capture.dispatched = true;
        Ok(())
    }

    fn complete(&mut self, id: &str) {
        if let Some(capture) = self.live.get_mut(id) {
            capture.terminal = true;
            if capture.clearable(&self.journal) {
                self.live.remove(id);
            }
        }
    }

    fn stop(&mut self, id: &str) {
        if self
            .live
            .get_mut(id)
            .is_some_and(|capture| !capture.cancel())
        {
            self.live.remove(id);
        }
    }

    fn poll(&mut self, profiles: &BTreeMap<String, Profile>) {
        if self
            .recovery
            .as_mut()
            .is_some_and(|pending| pending.poll(&self.journal, profiles))
        {
            self.recovery = None;
        }
        self.live.retain(|id, capture| {
            if capture.process.has_exited() {
                capture.terminal = true;
            }
            if capture.terminal {
                return !capture.clearable(&self.journal);
            }
            if capture.response.is_none()
                && capture
                    .close_at
                    .is_none_or(|prior| prior.elapsed() >= CLOSE_RETRY)
                && let Some(profile) = profiles
                    .get(&capture.install)
                    .filter(|profile| profile.capture_supported && capture.owned_by(profile))
            {
                let _ = profile
                    .tx
                    .try_send(json!({"v":1,"t":"cdp.close","conn":id}));
                capture.close_at = Some(Instant::now());
            }
            true
        });
    }

    fn terminal_receipt(&mut self, conn: &str, install: &str, profile: &Profile, proof: &str) {
        if let Some(recovery) = self.recovery.as_mut()
            && recovery.receipt(conn, install, profile, proof)
        {
            return;
        }
        if self.live.get(conn).is_some_and(|capture| {
            capture.dispatched
                && capture.install == install
                && capture.process.is_same_process(&profile.process)
                && capture
                    .record
                    .as_ref()
                    .is_some_and(|record| record.same_browser(profile) && record.confirms(proof))
        }) {
            self.complete(conn);
        }
    }
}

impl Channel {
    pub fn reap_captures(&self) {
        let mut state = self.inner.lock().unwrap();
        let Inner { profiles, runs, .. } = &mut *state;
        runs.captures.poll(profiles);
    }

    pub(super) fn stop_capture(&self, id: &str) {
        self.inner.lock().unwrap().runs.captures.stop(id);
        self.reap_captures();
    }

    pub(super) fn capture_frame(&self, link: &Link, frame: Value) {
        let Some(id) = frame["conn"].as_str() else {
            return;
        };
        let mut state = self.inner.lock().unwrap();
        let Inner {
            profiles,
            runs,
            store,
            ..
        } = &mut *state;
        let Some(profile) = profiles
            .get(&link.install)
            .filter(|profile| profile.id == link.id && profile.capture_supported)
        else {
            return;
        };
        if frame["t"] == "cdp.settled" {
            if let Some(proof) = frame["proof"].as_str() {
                runs.captures
                    .terminal_receipt(id, &link.install, profile, proof);
            }
            drop(state);
            self.reap_captures();
            (self.wake)();
            return;
        }
        let Some(capture) = runs.captures.live.get(id).filter(|capture| {
            capture.dispatched && capture.install == link.install && capture.owned_by(profile)
        }) else {
            return;
        };

        // On a reconnect only a terminal receipt can be replayed. A screenshot is delivered only
        // on the original channel and while the exact run still owns its visible, approved tab.
        if !profile.paired
            || profile.process.has_exited()
            || store
                .as_ref()
                .is_none_or(|s| !s.trusted(&profile.publisher))
            || capture.connection != link.id
        {
            return;
        }
        let visible = runs.active.get(&capture.run).is_some_and(|run| {
            run.connection == link.id && run.tab.as_ref().is_some_and(|tab| tab.visible)
        });
        let Some(response) = frame["msg"]
            .as_str()
            .and_then(|msg| serde_json::from_str::<Value>(msg).ok())
            .filter(|response| response["id"] == 1)
        else {
            return;
        };
        let completed = if capture.scroll {
            matches!(
                response["result"]["scroll"].as_str(),
                Some("moved" | "boundary" | "refused")
            )
        } else {
            response["result"]["data"].as_str().is_some()
                && response["result"]["document"]
                    .as_str()
                    .is_some_and(|value| value.len() == 36 && super::valid_id(value))
        };
        if completed {
            let sender = runs
                .captures
                .live
                .get_mut(id)
                .filter(|_| visible)
                .and_then(|capture| capture.response.take());
            runs.captures.complete(id);
            if let Some(sender) = sender {
                let _ = sender.send(response);
            }
        } else if let Some(capture) = runs.captures.live.get_mut(id)
            && let Some(sender) = capture.response.take()
        {
            let _ = sender.send(response);
        }
    }
}

#[cfg(test)]
#[path = "captures_tests.rs"]
mod tests;
