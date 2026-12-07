//! Request-scoped replies for authenticated service capability calls.

use crate::control_stream::{ControlEvent, ControlReply};
use ai_win_core::bridge::generated::shell_modules::ShellFailureMessage;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fmt,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

const MAX_ACTIVE: usize = 128;

struct Entry {
    live: Arc<AtomicBool>,
    dispatched: bool,
}

#[derive(Default)]
struct Active {
    generation: Option<u64>,
    entries: HashMap<String, Entry>,
    closed: bool,
}

impl Active {
    fn reset(&mut self, generation: Option<u64>) {
        for (_, entry) in self.entries.drain() {
            entry.live.store(false, Ordering::Release);
        }
        self.generation = generation;
    }

    fn admits(&self, id: &str, reply: &ControlReply) -> bool {
        if self.closed || self.generation != Some(reply.generation()) || !reply.is_connected() {
            return false;
        }
        if self.entries.contains_key(id) {
            // Two calls with one outstanding ID cannot be distinguished on the wire.
            reply.disconnect();
            return false;
        }
        true
    }
}

#[derive(Clone, Default)]
pub struct ServiceCalls(Arc<Mutex<Active>>);

impl fmt::Debug for ServiceCalls {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let state = self.0.lock().map_err(|_| fmt::Error)?;
        f.debug_struct("ServiceCalls")
            .field("generation", &state.generation)
            .field("pending", &state.entries.len())
            .field("closed", &state.closed)
            .finish()
    }
}

impl ServiceCalls {
    /// Observe on the transport thread, before STA dispatch. Cancellation never waits for a dialog.
    pub fn observe(&self, event: &ControlEvent) -> bool {
        let mut state = self.0.lock().expect("capability calls");
        match event {
            ControlEvent::Connected(reply) => {
                if state.closed {
                    reply.disconnect();
                    return false;
                }
                state.reset(Some(reply.generation()));
            }
            ControlEvent::Disconnected { generation } if state.generation == Some(*generation) => {
                state.reset(None);
            }
            ControlEvent::InvalidCapabilityCall { id, reply } => {
                if state.admits(id, reply) {
                    reply.send(error(
                        id,
                        "bad_request",
                        "This build cannot read the capability call.",
                    ));
                }
                return false;
            }
            ControlEvent::Frame { frame, reply } => match frame["type"].as_str() {
                Some("capability.call") => {
                    let Some(id) = frame["call"]["id"].as_str() else {
                        return false;
                    };
                    if !state.admits(id, reply) {
                        return false;
                    }
                    if state.entries.len() >= MAX_ACTIVE {
                        reply.send(error(id, "busy", "Shell is busy"));
                        return false;
                    }
                    state.entries.insert(
                        id.into(),
                        Entry {
                            live: Arc::new(true.into()),
                            dispatched: false,
                        },
                    );
                }
                Some("capability.cancel") => {
                    if state.generation == Some(reply.generation())
                        && let Some(entry) =
                            frame["id"].as_str().and_then(|id| state.entries.get(id))
                    {
                        // Hold the ID until its original queued or deferred operation releases it.
                        entry.live.store(false, Ordering::Release);
                    }
                    return false;
                }
                _ => {}
            },
            _ => {}
        }
        true
    }

    /// Take the only completion for a frame, including when the STA queue refuses admission.
    pub fn start(&self, reply: &ControlReply, id: &str) -> Option<ServiceOperation> {
        let mut state = self.0.lock().expect("capability calls");
        if state.generation != Some(reply.generation()) {
            return None;
        }
        let entry = state.entries.get_mut(id)?;
        if std::mem::replace(&mut entry.dispatched, true) {
            return None;
        }
        Some(ServiceOperation {
            id: id.into(),
            calls: Some(self.clone()),
            invocation: Invocation {
                live: entry.live.clone(),
                reply: reply.clone(),
            },
        })
    }

    pub fn close(&self) {
        let mut state = self.0.lock().expect("capability calls");
        state.closed = true;
        state.reset(None);
    }
}

/// A provider may retain this revocation check without retaining a right to reply.
#[derive(Clone, Debug)]
pub struct Invocation {
    live: Arc<AtomicBool>,
    reply: ControlReply,
}

impl Invocation {
    pub fn is_active(&self) -> bool {
        self.live.load(Ordering::Acquire) && self.reply.is_connected()
    }
}

pub struct ServiceOperation {
    id: String,
    calls: Option<ServiceCalls>,
    invocation: Invocation,
}

impl fmt::Debug for ServiceOperation {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ServiceOperation")
            .field("generation", &self.invocation.reply.generation())
            .field("active", &self.is_active())
            .finish()
    }
}

impl ServiceOperation {
    pub fn invocation(&self) -> &Invocation {
        &self.invocation
    }

    pub fn is_active(&self) -> bool {
        self.invocation.is_active()
    }

    pub fn complete(mut self, result: Result<Value, String>) {
        let frame = match result {
            Ok(value) => json!({"type":"capability.reply","id":self.id,"ok":true,"value":value}),
            Err(message) => {
                let code = if message == "Device is busy" {
                    "busy"
                } else {
                    "failed"
                };
                error(&self.id, code, message)
            }
        };
        self.settle(frame);
    }

    pub fn busy(mut self) {
        self.settle(error(&self.id, "busy", "Shell is busy"));
    }

    pub fn deny_hidden_panel(mut self) {
        self.settle(error(
            &self.id,
            "capability_denied",
            "The task panel is hidden",
        ));
    }

    fn settle(&mut self, frame: Value) {
        let Some(calls) = self.calls.take() else {
            return;
        };
        // Serialize outside the lock so cancellation and unrelated admissions can advance.
        let encoded = self.is_active().then(|| frame.to_string());
        let mut state = calls.0.lock().expect("capability calls");
        if !state
            .entries
            .get(&self.id)
            .is_some_and(|entry| Arc::ptr_eq(&entry.live, &self.invocation.live))
        {
            return;
        }
        if self.invocation.live.swap(false, Ordering::AcqRel)
            && let Some(encoded) = encoded
        {
            // Enqueue before releasing this ID. Cancellation and reconnect use the same lock.
            self.invocation.reply.send_capability_reply(encoded);
        }
        state.entries.remove(&self.id);
    }
}

impl Drop for ServiceOperation {
    fn drop(&mut self) {
        if self.calls.is_some() {
            self.settle(error(
                &self.id,
                "failed",
                "The native operation ended without a response.",
            ));
        }
    }
}

fn error(id: &str, code: &str, message: impl Into<String>) -> Value {
    let message = ShellFailureMessage::try_from(message.into())
        .unwrap_or_else(|_| ShellFailureMessage("The native operation failed.".into()));
    json!({"type":"capability.reply","id":id,"ok":false,"error":{"code":code,"message":message}})
}
