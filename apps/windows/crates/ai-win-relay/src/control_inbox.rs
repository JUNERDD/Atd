mod work;

pub use super::control_stream::{ComputerCancel, ComputerCancelReason};
use super::control_stream::{ComputerRequestFrame, ControlEvent, ControlReply};
pub use work::{ComputerCancellation, ComputerRequest, ComputerStop};

use self::work::{Work, error};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex, Weak},
};

const MAX_REQUESTS: usize = 16;
const MAX_REQUEST_BYTES: usize = 64 * 1024 * 1024;
const MAX_CANCEL_NOTICES: usize = 64;

/// The one registered computer provider receives these events on the shell STA. Only request
/// admission uses that thread: move the request to a bounded worker before long-running work.
#[derive(Debug)]
pub enum ComputerEvent {
    Connected {
        generation: u64,
    },
    Request(ComputerRequest),
    Cancelled {
        generation: u64,
        cancel: ComputerCancel,
    },
    Disconnected {
        generation: u64,
    },
}

enum Pending {
    Request(Arc<Work>),
    Cancel(ComputerCancel),
}

#[derive(Default)]
struct State {
    closed: bool,
    open: Option<ControlReply>,
    delivered: Option<u64>,
    pending: VecDeque<Pending>,
    cancellation_notices: usize,
    requests: Vec<Weak<Work>>,
}

impl State {
    fn end(&mut self, reason: ComputerStop) {
        if let Some(reply) = self.open.take() {
            for request in self.requests.iter().filter_map(Weak::upgrade) {
                if request.generation() == reply.generation() {
                    request.cancel(reason);
                }
            }
            self.pending.clear();
            self.cancellation_notices = 0;
            reply.disconnect();
        }
    }

    fn is_current(&self, reply: &ControlReply) -> bool {
        self.open
            .as_ref()
            .is_some_and(|current| current.generation() == reply.generation())
            && reply.is_connected()
    }

    fn request(
        &mut self,
        request: &ComputerRequestFrame,
        reply: &ControlReply,
    ) -> Option<Rejection> {
        if !self.is_current(reply) {
            return Some(Rejection::Unavailable);
        }
        let mut bytes = request.raw_request().len();
        let mut duplicate = false;
        self.requests.retain(|weak| {
            let Some(work) = weak.upgrade() else {
                return false;
            };
            bytes += work.frame.raw_request().len();
            duplicate |= work.generation() == reply.generation()
                && (work.frame.request_id() == request.request_id()
                    || (work.frame.run_id() == request.run_id()
                        && work.frame.operation_id() == request.operation_id()));
            true
        });
        if duplicate {
            // A second terminal reply using the same request identity could settle the original.
            self.end(ComputerStop::Disconnected);
            return None;
        }
        if self.requests.len() >= MAX_REQUESTS || bytes > MAX_REQUEST_BYTES {
            return Some(Rejection::Busy);
        }
        let work = Arc::new(Work::new(request.clone(), reply.clone()));
        self.requests.push(Arc::downgrade(&work));
        self.pending.push_back(Pending::Request(work));
        None
    }

    fn cancel(&mut self, cancel: &ComputerCancel, reply: &ControlReply) {
        if !self.is_current(reply) {
            return;
        }
        for work in self.requests.iter().filter_map(Weak::upgrade) {
            if work.generation() == reply.generation()
                && cancel.covers(work.frame.run_id(), work.frame.operation_id())
            {
                work.cancel(ComputerStop::Service(cancel.reason));
            }
        }
        // Even runs with no active request may hold previews, browser profiles, or preparation.
        // If their notice cannot be queued, force generation-wide cleanup instead.
        if self.cancellation_notices == MAX_CANCEL_NOTICES {
            self.end(ComputerStop::Disconnected);
            return;
        }
        self.cancellation_notices += 1;
        self.pending.push_back(Pending::Cancel(cancel.clone()));
    }

    fn drain(&mut self) -> (Vec<ComputerEvent>, Option<u64>, VecDeque<Pending>) {
        if self
            .open
            .as_ref()
            .is_some_and(|reply| !reply.is_connected())
        {
            self.end(ComputerStop::Disconnected);
        }
        let generation = self.open.as_ref().map(ControlReply::generation);
        let mut events = Vec::new();
        if generation != self.delivered {
            if let Some(generation) = std::mem::replace(&mut self.delivered, generation) {
                events.push(ComputerEvent::Disconnected { generation });
            }
            if let Some(generation) = generation {
                events.push(ComputerEvent::Connected { generation });
            }
        }
        self.cancellation_notices = 0;
        (events, generation, std::mem::take(&mut self.pending))
    }
}

#[derive(Debug)]
enum Rejection {
    Busy,
    Unavailable,
}

impl Rejection {
    fn reply(self, request: &ComputerRequestFrame, reply: &ControlReply) {
        let error = match self {
            Self::Busy => error("busy", "The computer host is busy."),
            Self::Unavailable => error(
                "hostUnavailable",
                "The shell has no available computer host.",
            ),
        };
        reply.send(request.reply(Err(error)));
    }
}

/// A bounded handoff for service connections and computer work. The authenticated transport
/// calls `observe` before the ordinary STA queue. Cancellation and connection loss take effect
/// immediately, regardless of whether a computer provider is registered.
#[derive(Clone, Default)]
pub struct ComputerInbox(Arc<Mutex<State>>);

impl std::fmt::Debug for ComputerInbox {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ComputerInbox").finish_non_exhaustive()
    }
}

impl ComputerInbox {
    /// Returns true for frames consumed exclusively by the computer inbox. Observe connection
    /// lifecycle events too, and wake the shell after receiving any control event.
    pub fn observe(&self, event: &ControlEvent, enabled: bool) -> bool {
        match event {
            ControlEvent::Connected(reply) => {
                let mut state = self.0.lock().expect("computer control inbox");
                if !state.closed {
                    state.end(ComputerStop::Disconnected);
                    state.open = Some(reply.clone());
                } else {
                    reply.disconnect();
                }
                false
            }
            ControlEvent::Disconnected { generation } => {
                let mut state = self.0.lock().expect("computer control inbox");
                if state.open.as_ref().map(ControlReply::generation) == Some(*generation) {
                    state.end(ComputerStop::Disconnected);
                }
                false
            }
            ControlEvent::ComputerRequest { request, reply } => {
                let rejection = if enabled {
                    self.0
                        .lock()
                        .expect("computer control inbox")
                        .request(request, reply)
                } else {
                    Some(Rejection::Unavailable)
                };
                if let Some(rejection) = rejection {
                    rejection.reply(request, reply);
                }
                true
            }
            ControlEvent::ComputerCancel { cancel, reply } => {
                if enabled {
                    self.0
                        .lock()
                        .expect("computer control inbox")
                        .cancel(cancel, reply);
                }
                true
            }
            _ => false,
        }
    }

    /// Drain on the STA, including the last delivered generation's cleanup after overflow,
    /// connection loss, or shutdown. A newer generation is always announced after that cleanup.
    pub fn drain(&self) -> Vec<ComputerEvent> {
        let (mut events, generation, pending) =
            self.0.lock().expect("computer control inbox").drain();
        if let Some(generation) = generation {
            events.extend(pending.into_iter().filter_map(|pending| {
                match pending {
                    Pending::Request(work) => ComputerRequest::new(work)
                        .reject_if_cancelled()
                        .map(ComputerEvent::Request),
                    Pending::Cancel(cancel) => {
                        Some(ComputerEvent::Cancelled { generation, cancel })
                    }
                }
            }));
        }
        events
    }

    /// Stop immediately before shutting down the provider. Drain once after close to deliver
    /// generation cleanup on the STA.
    pub fn close(&self) {
        let mut state = self.0.lock().expect("computer control inbox");
        state.closed = true;
        state.end(ComputerStop::ShellShutdown);
    }
}
