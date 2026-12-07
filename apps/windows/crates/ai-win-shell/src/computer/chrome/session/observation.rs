use super::super::super::engines::SelectedWorkerProvider;
use super::{
    Channel, Inner,
    cdp_op::{CdpIo, LeaseMode, PreparedCommand, SelectedChrome, SelectedOp, deadline_passed},
    now,
    preview::Preview,
    runs::public_url,
    targets::{Reply, active, error, not_allowed},
    valid_id,
};
use ai_win_driver_kit::computer::{
    admission::Envelope,
    read_capture::{Current, ReadScope},
};
#[path = "jpeg_observation.rs"]
mod jpeg_observation;
use serde_json::{Value, json};
use std::sync::Arc;
struct ContextRead<'a> {
    scope: &'a ReadScope,
    previous: Preview,
}

impl Channel {
    pub(in super::super::super) fn context_observation(
        self: &Arc<Self>,
        op: &Value,
        envelope: &Envelope,
        stopped: &dyn Fn() -> bool,
        scope: &ReadScope,
        worker: Option<&dyn SelectedWorkerProvider>,
    ) -> Result<(Value, Current), Value> {
        self.context_observation_with(
            op,
            envelope,
            stopped,
            scope,
            &SelectedChrome { provider: worker },
        )
    }

    fn context_observation_with(
        self: &Arc<Self>,
        op: &Value,
        envelope: &Envelope,
        stopped: &dyn Fn() -> bool,
        scope: &ReadScope,
        io: &impl CdpIo,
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
        envelope: &Envelope,
        stopped: &dyn Fn() -> bool,
        worker: Option<&dyn SelectedWorkerProvider>,
    ) -> Reply {
        self.observe_read(
            op,
            envelope,
            stopped,
            None,
            &SelectedChrome { provider: worker },
        )
    }

    fn observe_read(
        &self,
        op: &Value,
        envelope: &Envelope,
        stopped: &dyn Fn() -> bool,
        context: Option<&ContextRead<'_>>,
        io: &impl CdpIo,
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
        let lease = match context {
            Some(read) => LeaseMode::Context(read.scope),
            None => LeaseMode::Exclusive("Another screen capture is running or stopping."),
        };
        let operation = envelope.operation_id.clone();
        let outcome = self.run_selected_cdp_op(
            SelectedOp {
                envelope,
                operation,
                lease,
            },
            io,
            &stopped,
            &current,
            |run| {
                if run.target.as_ref() != Some(&op["targetRef"]) {
                    return Err(not_allowed());
                }
                let until = context.map_or(run.until, |read| {
                    run.until.min(read.previous.observation().2)
                });
                Ok((until, PreparedCommand::Screenshot))
            },
        )?;
        let mut state = self.inner.lock().unwrap();
        if stopped()
            || deadline_passed(outcome.deadline)
            || !current(&state)
            || active(&mut state, envelope)
                .and_then(|run| run.tab.as_ref())
                .is_none_or(|tab| !tab.visible || tab.url != outcome.url)
        {
            return Err(not_allowed());
        }
        if !io.unlocked() {
            return Err(error("locked", "The Windows session is locked."));
        }
        let frame = outcome.response?;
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
            &outcome.conn,
            &public_url(&outcome.url).ok_or_else(not_allowed)?,
            data,
            &now(),
        )
        .ok_or_else(not_allowed)?;
        if stopped() || deadline_passed(outcome.deadline) || !current(&state) {
            return Err(not_allowed());
        }
        if context.is_none()
            && let Some(run) = active(&mut state, envelope)
        {
            super::scroll::Observed::remember(run, &outcome.conn, &frame["result"]["document"]);
        }
        Ok(observed)
    }
}

fn context_request(op: &Value, envelope: &Envelope) -> Result<(), Value> {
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
    if envelope.tool_call_id != "service:screen-context" || !valid_id(&envelope.operation_id) {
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

#[cfg(test)]
#[path = "observation_tests.rs"]
mod tests;
