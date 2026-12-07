use super::super::{
    super::{
        engines::{PreparedSelectedWorker, SelectedWorkerProvider},
        sharing::desktop::interactive,
    },
    cdp_relay,
};
use super::{
    Channel, Inner,
    captures::Capture,
    recovery::{Kind, Recorded},
    store,
    targets::{active, error, not_allowed, unavailable},
};
use ai_win_chrome_host::k2::{CaptureSelection, ConnId, K2OutboundFrame};
use ai_win_core::capabilities::arbiter::DeviceResource;
use ai_win_driver_kit::computer::{admission::Envelope, read_capture::ReadScope};
use serde_json::Value;
use std::{
    io,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use tokio::sync::oneshot;

pub(super) trait CdpIo {
    type Worker;

    fn unlocked(&self) -> bool;
    fn prepare(&self) -> Result<Self::Worker, Value>;
    fn exchange(
        &self,
        worker: Self::Worker,
        conn: &str,
        command: cdp_relay::Command<'_>,
        receiver: oneshot::Receiver<Value>,
        dispatch: impl FnOnce(Value) -> io::Result<()>,
        stopped: &dyn Fn() -> bool,
    ) -> Result<Value, Value>;
}

pub(super) struct SelectedChrome<'a> {
    pub provider: Option<&'a dyn SelectedWorkerProvider>,
}

impl CdpIo for SelectedChrome<'_> {
    type Worker = Box<dyn PreparedSelectedWorker>;

    fn unlocked(&self) -> bool {
        interactive()
    }

    fn prepare(&self) -> Result<Self::Worker, Value> {
        let provider = self.provider.ok_or_else(|| {
            error(
                "targetUnavailable",
                "The managed browser add-on is not installed.",
            )
        })?;
        provider
            .prepare()
            .map_err(|reason| error("targetUnavailable", &reason))
    }

    fn exchange(
        &self,
        worker: Self::Worker,
        conn: &str,
        command: cdp_relay::Command<'_>,
        receiver: oneshot::Receiver<Value>,
        dispatch: impl FnOnce(Value) -> io::Result<()>,
        stopped: &dyn Fn() -> bool,
    ) -> Result<Value, Value> {
        let message = match command {
            cdp_relay::Command::Screenshot => "Chrome could not capture the authorized page.",
            cdp_relay::Command::Scroll { .. } => "Chrome could not scroll the authorized page.",
        };
        cdp_relay::exchange(worker, conn, command, receiver, dispatch, stopped)
            .map_err(|_| error("targetUnavailable", message))
    }
}

pub(super) enum PreparedCommand {
    Screenshot,
    Scroll {
        direction: &'static str,
        document: String,
    },
}

impl PreparedCommand {
    fn kind(&self) -> Kind {
        match self {
            Self::Screenshot => Kind::Capture,
            Self::Scroll { .. } => Kind::Scroll,
        }
    }

    fn as_relay(&self, deadline: i64) -> cdp_relay::Command<'_> {
        match self {
            Self::Screenshot => cdp_relay::Command::Screenshot,
            Self::Scroll {
                direction,
                document,
            } => cdp_relay::Command::Scroll {
                direction,
                document,
                deadline,
            },
        }
    }
}

pub(super) enum LeaseMode<'a> {
    Exclusive(&'static str),
    Context(&'a ReadScope),
}

pub(super) struct SelectedOp<'a> {
    pub envelope: &'a Envelope,
    pub operation: String,
    pub lease: LeaseMode<'a>,
}

pub(super) struct CdpOutcome {
    pub conn: String,
    pub url: String,
    pub deadline: i64,
    pub dispatched: bool,
    pub response: Result<Value, Value>,
}

// Wall time crosses K2. Cap it by both the server's deadline and the remaining monotonic grant.
fn deadline_for_selection(deadline_at: &str, until: Instant) -> Result<i64, Value> {
    let expired = || error("timeout", "The selected Chrome request expired.");
    let now = OffsetDateTime::now_utc();
    let remaining = until.saturating_duration_since(Instant::now());
    let service = OffsetDateTime::parse(deadline_at, &Rfc3339).map_err(|_| expired())?;
    let deadline = service.min(now + remaining.min(Duration::from_millis(2500)));
    if deadline <= now {
        return Err(expired());
    }
    i64::try_from(deadline.unix_timestamp_nanos() / 1_000_000).map_err(|_| expired())
}

pub(super) fn deadline_passed(deadline: i64) -> bool {
    OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000 >= i128::from(deadline)
}

impl Channel {
    pub(super) fn run_selected_cdp_op(
        &self,
        request: SelectedOp<'_>,
        io: &impl CdpIo,
        stopped: &dyn Fn() -> bool,
        current: &dyn Fn(&Inner) -> bool,
        prepare_run: impl FnOnce(&mut super::runs::Run) -> Result<(Instant, PreparedCommand), Value>,
    ) -> Result<CdpOutcome, Value> {
        let SelectedOp {
            envelope,
            operation,
            lease: lease_mode,
        } = request;
        let run_id = envelope.run_id.as_str();
        let conn = store::random_hex().map_err(|_| {
            error(
                "engineFailed",
                "Cannot identify the selected Chrome operation.",
            )
        })?;
        let proof = store::random_hex()
            .map_err(|_| error("engineFailed", "Cannot seal the selected Chrome operation."))?;
        let worker = io.prepare()?;
        let (sender, receiver) = oneshot::channel();
        let (tx, url, selection, deadline, record, prepared) = {
            let mut state = self.inner.lock().unwrap();
            if stopped() || !current(&state) {
                return Err(not_allowed());
            }
            if matches!(lease_mode, LeaseMode::Context(_))
                && !state.runs.captures.allows_context_read()
            {
                return Err(error(
                    "busy",
                    "Another screen capture is running or stopping.",
                ));
            }
            let run = active(&mut state, envelope).ok_or_else(not_allowed)?;
            if !run
                .tab
                .as_ref()
                .is_some_and(|tab| tab.visible && tab.target.is_some())
            {
                return Err(not_allowed());
            }
            let (until, prepared) = prepare_run(run)?;
            let tab = run
                .tab
                .as_ref()
                .filter(|tab| tab.visible)
                .ok_or_else(not_allowed)?;
            let target = tab.target.as_ref().ok_or_else(not_allowed)?;
            let deadline = deadline_for_selection(&envelope.deadline_at, until)?;
            let (install, connection, url, tab_id, target_id) = (
                run.installation.clone(),
                run.connection.clone(),
                tab.url.clone(),
                tab.id,
                target.clone(),
            );
            let profile = state
                .profiles
                .get(&install)
                .filter(|p| p.paired && p.selected_capture && p.id == connection)
                .ok_or_else(unavailable)?;
            let tx = profile.tx.clone();
            let process = profile.process.clone();
            let lease = match lease_mode {
                LeaseMode::Context(scope) => scope
                    .claim(&envelope.task_id, run_id)
                    .map_err(|_| error("busy", "Another screen capture is running or stopping."))?,
                LeaseMode::Exclusive(message) => self
                    .devices
                    .claim(&[DeviceResource::ScreenCapture])
                    .map(Into::into)
                    .map_err(|_| error("busy", message))?,
            };
            let kind = prepared.kind();
            let record = Recorded::new(&conn, &install, &operation, &proof, kind, profile);
            let selection = CaptureSelection {
                tab_id,
                run_id: run_id.to_owned(),
                target_id,
                url: url.clone(),
                proof,
                deadline,
            };
            let mut capture = Capture::new(
                run_id.to_owned(),
                operation,
                install,
                connection,
                process,
                lease,
                sender,
            );
            if kind == Kind::Scroll {
                capture = capture.scrolling();
            }
            state.runs.captures.insert(conn.clone(), capture);
            (tx, url, selection, deadline, record, prepared)
        };
        let dispatched = AtomicBool::new(false);
        let aborted = || {
            stopped()
                || deadline_passed(deadline)
                || !io.unlocked()
                || self.relay.endpoint().is_none()
        };
        let response = io.exchange(
            worker,
            &conn,
            prepared.as_relay(deadline),
            receiver,
            |command| {
                if aborted() {
                    return Err(io::ErrorKind::Interrupted.into());
                }
                let conn_id = ConnId::new(&conn).ok_or(io::ErrorKind::InvalidInput)?;
                let frames = [
                    K2OutboundFrame::CdpOpen {
                        conn: conn_id.clone(),
                        selection: Some(selection),
                    },
                    K2OutboundFrame::Cdp {
                        conn: conn_id,
                        msg: serde_json::to_string(&command)?,
                    },
                ];
                let mut state = self.inner.lock().unwrap();
                if aborted()
                    || !current(&state)
                    || active(&mut state, envelope).is_none_or(|run| {
                        !run.tab
                            .as_ref()
                            .is_some_and(|tab| tab.visible && tab.url == url)
                    })
                {
                    return Err(io::ErrorKind::Interrupted.into());
                }
                state.runs.captures.dispatch(&conn, &tx, frames, record)?;
                dispatched.store(true, Ordering::Release);
                Ok(())
            },
            &aborted,
        );
        self.stop_capture(&conn);
        Ok(CdpOutcome {
            conn,
            url,
            deadline,
            dispatched: dispatched.load(Ordering::Acquire),
            response,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_selected_actions_by_service_and_run_deadlines() {
        let service = (OffsetDateTime::now_utc() + Duration::from_secs(10))
            .format(&Rfc3339)
            .unwrap();
        assert!(deadline_for_selection(&service, Instant::now()).is_err());
        assert!(deadline_for_selection("invalid", Instant::now()).is_err());
        let beyond = Instant::now() + Duration::from_secs(30);
        let maximum = OffsetDateTime::now_utc() + Duration::from_millis(2600);
        let limited = i128::from(deadline_for_selection(&service, beyond).unwrap()) * 1_000_000;
        assert!(limited <= maximum.unix_timestamp_nanos());
        let sooner = OffsetDateTime::now_utc() + Duration::from_millis(500);
        let sooner_str = sooner.format(&Rfc3339).unwrap();
        assert_eq!(
            i128::from(deadline_for_selection(&sooner_str, beyond).unwrap()),
            sooner.unix_timestamp_nanos() / 1_000_000
        );
    }
}
