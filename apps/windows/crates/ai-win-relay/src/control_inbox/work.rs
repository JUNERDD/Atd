use super::{ComputerCancelReason, ComputerRequestFrame, ControlReply};
use serde_json::{Value, json};
use std::{
    sync::{Arc, Condvar, Mutex},
    time::Duration,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ComputerStop {
    Service(ComputerCancelReason),
    Disconnected,
    ShellShutdown,
}

impl ComputerStop {
    fn error(self) -> Value {
        match self {
            Self::Service(ComputerCancelReason::TimedOut) => {
                error("timeout", "The computer operation timed out.")
            }
            _ => error("cancelled", "The computer operation was stopped."),
        }
    }
}

#[derive(Debug, Default)]
struct StopSignal {
    reason: Mutex<Option<ComputerStop>>,
    changed: Condvar,
}

/// The worker can wait for cancellation without polling the STA. A service cancellation, shell
/// shutdown, or lost connection wakes all waiters. The first stop reason for a request is stable.
#[derive(Debug, Clone, Default)]
pub struct ComputerCancellation(Arc<StopSignal>);

impl ComputerCancellation {
    pub fn reason(&self) -> Option<ComputerStop> {
        *self.0.reason.lock().expect("computer cancellation")
    }

    pub fn wait(&self) -> ComputerStop {
        let state = self.0.reason.lock().expect("computer cancellation");
        self.0
            .changed
            .wait_while(state, |reason| reason.is_none())
            .expect("computer cancellation")
            .expect("cancellation was signalled")
    }

    pub fn wait_timeout(&self, timeout: Duration) -> Option<ComputerStop> {
        let state = self.0.reason.lock().expect("computer cancellation");
        *self
            .0
            .changed
            .wait_timeout_while(state, timeout, |reason| reason.is_none())
            .expect("computer cancellation")
            .0
    }

    fn cancel(&self, reason: ComputerStop) {
        let mut state = self.0.reason.lock().expect("computer cancellation");
        if state.is_none() {
            *state = Some(reason);
            self.0.changed.notify_all();
        }
    }
}

#[derive(Debug)]
pub(super) struct Work {
    pub frame: ComputerRequestFrame,
    reply: ControlReply,
    cancellation: ComputerCancellation,
}

impl Work {
    pub(super) fn new(frame: ComputerRequestFrame, reply: ControlReply) -> Self {
        Self {
            frame,
            reply,
            cancellation: ComputerCancellation::default(),
        }
    }

    pub(super) fn generation(&self) -> u64 {
        self.reply.generation()
    }

    pub(super) fn cancel(&self, reason: ComputerStop) {
        self.cancellation.cancel(reason);
    }
}

/// A live transport request. The provider validates `frame().raw_request()` before executing and
/// checks the cancellation signal before acquiring devices and before each dispatch. Any acquired
/// lease must outlive the dispatch, including shutdown and cancellation, until its worker stops.
#[must_use = "complete the computer request or explicitly refuse it before dispatch"]
#[derive(Debug)]
pub struct ComputerRequest {
    work: Arc<Work>,
    settled: bool,
}

impl ComputerRequest {
    pub(super) fn new(work: Arc<Work>) -> Self {
        Self {
            work,
            settled: false,
        }
    }

    pub fn frame(&self) -> &ComputerRequestFrame {
        &self.work.frame
    }

    pub fn generation(&self) -> u64 {
        self.work.generation()
    }

    pub fn cancellation(&self) -> &ComputerCancellation {
        &self.work.cancellation
    }

    /// Use before handing a request to the worker; this response is safe before any dispatch.
    pub fn reject_if_cancelled(self) -> Option<Self> {
        let stopped = self
            .cancellation()
            .reason()
            .or_else(|| (!self.work.reply.is_connected()).then_some(ComputerStop::Disconnected));
        if let Some(reason) = stopped {
            self.complete(Err(reason.error()));
            None
        } else {
            Some(self)
        }
    }

    pub fn progress(&self, progress: Value) -> bool {
        self.work
            .reply
            .send(json!({"type":"computer.progress","progress":progress}))
    }

    /// Nonblocking and bound to the original connection; the transport supplies the reply
    /// identity. A provider must preserve evidence of dispatch in the result even on cancellation.
    pub fn complete(mut self, result: Result<Value, Value>) -> bool {
        self.settled = true;
        self.work.reply.send(self.frame().reply(result))
    }
}

impl Drop for ComputerRequest {
    fn drop(&mut self) {
        if !self.settled {
            // The operation may have dispatched. Force reconciliation rather than synthesizing
            // a reply which would tell the service that no action took place.
            self.work.reply.disconnect();
        }
    }
}

pub(super) fn error(code: &str, message: &str) -> Value {
    json!({"code":code,"message":message})
}
