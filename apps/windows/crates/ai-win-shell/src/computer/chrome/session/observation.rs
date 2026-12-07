use super::super::super::read_capture::{Current, ReadScope};
use super::{
    Channel, Inner,
    captures::Capture,
    now,
    preview::Preview,
    recovery::{Kind, Recorded},
    runs::public_url,
    store,
    targets::{Reply, active, error, not_allowed, unavailable},
    valid_id,
};
use ai_win_core::capabilities::arbiter::DeviceResource;
#[path = "jpeg_observation.rs"]
mod jpeg_observation;
#[path = "observation_io.rs"]
mod observation_io;
use observation_io::{CaptureIo, SelectedChrome};
use serde_json::{Value, json};
use std::sync::Arc;
use time::OffsetDateTime;
use tokio::sync::oneshot;
struct ContextRead<'a> {
    scope: &'a ReadScope,
    previous: Preview,
}

impl Channel {
    pub(in super::super) fn context_observation(
        self: &Arc<Self>,
        op: &Value,
        envelope: &Value,
        stopped: &dyn Fn() -> bool,
        scope: &ReadScope,
    ) -> Result<(Value, Current), Value> {
        self.context_observation_with(op, envelope, stopped, scope, &SelectedChrome)
    }

    fn context_observation_with(
        self: &Arc<Self>,
        op: &Value,
        envelope: &Value,
        stopped: &dyn Fn() -> bool,
        scope: &ReadScope,
        io: &impl CaptureIo,
    ) -> Result<(Value, Current), Value> {
        context_request(op, envelope)?;
        if stopped() || !scope.current() {
            return Err(cancelled());
        }
        let context = {
            let state = self.inner.lock().unwrap();
            if !state.runs.captures.allows_context_read() {
                return Err(busy());
            }
            let previous = self
                .context_preview(&state, envelope, &op["targetRef"])
                .ok_or_else(not_allowed)?;
            ContextRead { scope, previous }
        };
        let reply = self.observe_read(op, envelope, stopped, Some(&context), io)?;
        let channel = Arc::downgrade(self);
        let previous = context.previous;
        // This proof belongs to the newly captured reply. It keeps the original selected
        // document live without registering the new screenshot as an action observation.
        let guarded = scope.guard(Arc::new(move || {
            channel.upgrade().is_some_and(|channel| {
                channel
                    .inner
                    .try_lock()
                    .is_ok_and(|state| previous.current(&state, channel.relay.endpoint().as_ref()))
            })
        }));
        if !guarded() {
            return Err(not_allowed());
        }
        Ok((reply, guarded))
    }

    pub(super) fn observe(
        &self,
        op: &Value,
        envelope: &Value,
        stopped: &dyn Fn() -> bool,
    ) -> Reply {
        self.observe_read(op, envelope, stopped, None, &SelectedChrome)
    }

    fn observe_read(
        &self,
        op: &Value,
        envelope: &Value,
        stopped: &dyn Fn() -> bool,
        context: Option<&ContextRead<'_>>,
        io: &impl CaptureIo,
    ) -> Reply {
        let stopped = || stopped() || context.is_some_and(|read| !read.scope.current());
        let current = |state: &Inner| {
            context.is_none_or(|read| read.previous.current(state, self.relay.endpoint().as_ref()))
        };
        if stopped() {
            return Err(cancelled());
        }
        if op["include"]["screenshot"] != true
            || op.get("region").is_some()
            || op.get("surfaceRefId").is_some()
        {
            return Err(error(
                "unsupported",
                "Observe a screenshot of the selected Chrome tab.",
            ));
        }
        if !io.unlocked() {
            return Err(error("locked", "The Windows session is locked."));
        }
        let conn = store::random_hex()
            .map_err(|_| error("engineFailed", "Cannot identify the selection."))?;
        let run_id = envelope["runId"].as_str().ok_or_else(not_allowed)?;
        let proof = store::random_hex()
            .map_err(|_| error("engineFailed", "Cannot seal the selected Chrome operation."))?;
        let worker = io.prepare()?;
        let (sender, receiver) = oneshot::channel();
        let (tx, url, selection, deadline, record) = {
            let mut state = self.inner.lock().unwrap();
            if stopped() || !current(&state) {
                return Err(not_allowed());
            }
            if context.is_some() && !state.runs.captures.allows_context_read() {
                return Err(busy());
            }
            let run = active(&mut state, envelope).ok_or_else(not_allowed)?;
            let tab = run
                .tab
                .as_ref()
                .filter(|tab| tab.visible)
                .ok_or_else(not_allowed)?;
            if run.target.as_ref() != Some(&op["targetRef"]) {
                return Err(not_allowed());
            }
            let target = tab.target.as_ref().ok_or_else(not_allowed)?;
            let until = context.map_or(run.until, |read| {
                run.until.min(read.previous.observation().2)
            });
            let deadline = super::deadline::for_selection(envelope, until)?;
            let selection = json!({"runId":run_id,"tabId":tab.id,"targetId":target,"url":tab.url,"proof":proof,"deadline":deadline});
            let (install, connection, url) = (
                run.installation.clone(),
                run.connection.clone(),
                tab.url.clone(),
            );
            let profile = state
                .profiles
                .get(&install)
                .filter(|p| p.paired && p.capture_supported && p.id == connection)
                .ok_or_else(unavailable)?;
            let tx = profile.tx.clone();
            let process = profile.process.clone();
            let lease = match context {
                Some(read) => read
                    .scope
                    .claim(envelope["taskId"].as_str().ok_or_else(not_allowed)?, run_id),
                None => self
                    .devices
                    .claim(&[DeviceResource::ScreenCapture])
                    .map(Into::into),
            }
            .map_err(|_| busy())?;
            let operation = envelope["operationId"]
                .as_str()
                .unwrap_or_default()
                .to_owned();
            let record = Recorded::new(&conn, &install, &operation, &proof, Kind::Capture, profile);
            state.runs.captures.insert(
                conn.clone(),
                Capture::new(
                    run_id.to_owned(),
                    operation,
                    install,
                    connection,
                    process,
                    lease,
                    sender,
                ),
            );
            (tx, url, selection, deadline, record)
        };
        let response = io.exchange(
            worker,
            &conn,
            receiver,
            |command| {
                let frames = [
                    json!({"v":1,"t":"cdp.open","conn":conn,"selection":selection}),
                    json!({"v":1,"t":"cdp","conn":conn,"msg":serde_json::to_string(&command)?}),
                ];
                let mut state = self.inner.lock().unwrap();
                if stopped()
                    || deadline_passed(deadline)
                    || !current(&state)
                    || !io.unlocked()
                    || active(&mut state, envelope).is_none_or(|run| {
                        !run.tab
                            .as_ref()
                            .is_some_and(|tab| tab.visible && tab.url == url)
                    })
                {
                    return Err(std::io::ErrorKind::Interrupted.into());
                }
                state.runs.captures.dispatch(&conn, &tx, frames, record)
            },
            &|| {
                stopped()
                    || deadline_passed(deadline)
                    || !io.unlocked()
                    || self.relay.endpoint().is_none()
            },
        );
        self.stop_capture(&conn);
        let mut state = self.inner.lock().unwrap();
        if stopped()
            || deadline_passed(deadline)
            || !current(&state)
            || active(&mut state, envelope)
                .and_then(|run| run.tab.as_ref())
                .is_none_or(|tab| !tab.visible || tab.url != url)
        {
            return Err(not_allowed());
        }
        if !io.unlocked() {
            return Err(error("locked", "The Windows session is locked."));
        }
        let frame = response?;
        let data = frame["result"]["data"].as_str().ok_or_else(|| {
            error(
                "targetUnavailable",
                "Chrome could not capture the authorized page.",
            )
        })?;
        if context.is_some_and(|read| frame["result"]["document"] != read.previous.observation().1)
        {
            return Err(not_allowed());
        }
        let observed = jpeg_observation::result(
            op,
            &conn,
            &public_url(&url).ok_or_else(not_allowed)?,
            data,
            &now(),
        )
        .ok_or_else(not_allowed)?;
        if stopped() || deadline_passed(deadline) || !current(&state) {
            return Err(not_allowed());
        }
        if context.is_none()
            && let Some(run) = active(&mut state, envelope)
        {
            super::scroll::Observed::remember(run, &conn, &frame["result"]["document"]);
        }
        Ok(observed)
    }
}

fn context_request(op: &Value, envelope: &Value) -> Result<(), Value> {
    if op["kind"] != "observe"
        || op["targetRef"]["engine"] != "chrome"
        || op.as_object().is_none_or(|fields| fields.len() != 3)
        || op["include"] != json!({"screenshot":true,"tree":false,"text":false})
    {
        return Err(error(
            "unsupported",
            "Screen context can read only a selected Chrome screenshot.",
        ));
    }
    let run = envelope["runId"]
        .as_str()
        .filter(|id| valid_id(id))
        .ok_or_else(not_allowed)?;
    if envelope["taskId"].as_str().is_none_or(|id| !valid_id(id))
        || envelope["operationId"]
            .as_str()
            .is_none_or(|id| !valid_id(id))
        || envelope["executionId"] != format!("root:{run}")
        || envelope["toolCallId"] != "service:screen-context"
        || envelope["unattended"] != false
        || envelope["foregroundAllowed"] != false
        || envelope.get("grantRef").is_some()
    {
        return Err(error(
            "notQualified",
            "Screen context requires an attended read of this task's selected page.",
        ));
    }
    Ok(())
}

fn cancelled() -> Value {
    error(
        "cancelled",
        "The selected Chrome screenshot is no longer authorized.",
    )
}

fn busy() -> Value {
    error("busy", "Another screen capture is running or stopping.")
}

fn deadline_passed(deadline: i64) -> bool {
    OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000 >= i128::from(deadline)
}

#[cfg(test)]
#[path = "observation_tests.rs"]
mod tests;
