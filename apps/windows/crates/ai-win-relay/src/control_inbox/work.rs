use super::{ComputerCancelReason, ComputerRequestFrame, ControlReply};
use serde_json::{Value, json};
use std::{
    sync::{Arc, Condvar, Mutex, OnceLock},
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
    reason: OnceLock<ComputerStop>,
    wait: Mutex<()>,
    changed: Condvar,
}

/// The worker can wait for cancellation without polling the STA. A service cancellation, shell
/// shutdown, or lost connection wakes all waiters. The first stop reason for a request is stable.
#[derive(Debug, Clone, Default)]
pub struct ComputerCancellation(Arc<StopSignal>);

impl ComputerCancellation {
    pub fn reason(&self) -> Option<ComputerStop> {
        self.0.reason.get().copied()
    }

    pub fn wait(&self) -> ComputerStop {
        let _wait = self
            .0
            .changed
            .wait_while(self.0.wait.lock().expect("computer cancellation"), |_| {
                self.reason().is_none()
            })
            .expect("computer cancellation");
        self.reason().expect("cancellation was signalled")
    }

    pub fn wait_timeout(&self, timeout: Duration) -> Option<ComputerStop> {
        let _wait = self
            .0
            .changed
            .wait_timeout_while(
                self.0.wait.lock().expect("computer cancellation"),
                timeout,
                |_| self.reason().is_none(),
            )
            .expect("computer cancellation");
        self.reason()
    }

    fn cancel(&self, reason: ComputerStop) {
        let _wait = self.0.wait.lock().expect("computer cancellation");
        if self.0.reason.set(reason).is_ok() {
            self.0.changed.notify_all();
        }
    }
}

#[derive(Debug)]
pub(super) struct Work {
    pub frame: ComputerRequestFrame,
    generation: u64,
    // Admission takes the sender so a queued observation can retain Work without retaining its queue.
    pending_reply: Mutex<Option<ControlReply>>,
    cancellation: ComputerCancellation,
}

impl Work {
    pub(super) fn new(frame: ComputerRequestFrame, reply: ControlReply) -> Self {
        Self {
            frame,
            generation: reply.generation(),
            pending_reply: Mutex::new(Some(reply)),
            cancellation: ComputerCancellation::default(),
        }
    }

    pub(super) fn generation(&self) -> u64 {
        self.generation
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
    reply: ControlReply,
    settled: bool,
}

impl ComputerRequest {
    pub(super) fn new(work: Arc<Work>) -> Self {
        let reply = work
            .pending_reply
            .lock()
            .expect("computer request admission")
            .take()
            .expect("computer request is admitted once");
        Self {
            work,
            reply,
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
            .or_else(|| (!self.reply.is_connected()).then_some(ComputerStop::Disconnected));
        if let Some(reason) = stopped {
            self.complete(Err(reason.error()));
            None
        } else {
            Some(self)
        }
    }

    pub fn progress(&self, progress: Value) -> bool {
        self.reply
            .send(json!({"type":"computer.progress","progress":progress}))
    }

    /// Nonblocking and bound to the original connection; the transport supplies the reply
    /// identity. A provider must preserve evidence of dispatch in the result even on cancellation.
    pub fn complete(mut self, result: Result<Value, Value>) -> bool {
        self.settled = true;
        self.reply.send(self.frame().reply(result))
    }

    /// Enqueue an authorized, read-only observation. The source guard must be cheap and safe
    /// to call on the socket writer immediately before the WebSocket accepts the reply.
    /// Returns whether a terminal reply entered the transport queue.
    pub fn complete_observation(
        mut self,
        value: Value,
        is_current: Arc<dyn Fn() -> bool + Send + Sync>,
    ) -> bool {
        self.settled = true;
        let work = self.work.clone();
        self.reply
            .send_observation(self.frame().reply(Ok(value)), move || {
                let current = is_current();
                let stop = work.cancellation.reason();
                if current && stop.is_none() {
                    return None;
                }
                let reason = stop.unwrap_or(ComputerStop::Service(ComputerCancelReason::Revoked));
                Some(work.frame.reply(Err(reason.error())))
            })
    }
}

impl Drop for ComputerRequest {
    fn drop(&mut self) {
        if !self.settled {
            // The operation may have dispatched. Force reconciliation rather than synthesizing
            // a reply which would tell the service that no action took place.
            self.reply.disconnect();
        }
    }
}

pub(super) fn error(code: &str, message: &str) -> Value {
    json!({"code":code,"message":message})
}
