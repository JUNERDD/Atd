use std::{sync::Arc, time::Duration};

use serde_json::{Value, json};
use tokio::{
    sync::{OwnedSemaphorePermit, Semaphore, mpsc, watch},
    task::JoinHandle,
};
use tokio_tungstenite::tungstenite::{Error, Message, error::CapacityError};

pub use crate::control_frames::{ComputerCancel, ComputerCancelReason, ComputerRequestFrame};

use crate::{
    RelayState,
    control_frames::message_type,
    endpoint::ServiceConnection,
    service_socket::{self, MAX_MESSAGE_BYTES, SERVICE_RESTART, SERVICE_RESTART_REASON},
};

mod stream;
use stream::{ControlSocket, announce, exchange};

#[derive(Debug, Clone, PartialEq)]
pub struct ControlAnnouncements {
    /// The array of active `{module, ops}` entries from the shell's module registry.
    pub modules: Value,
    pub computer_hello: Option<Value>,
    pub system_proxy: Option<Value>,
}

impl Default for ControlAnnouncements {
    fn default() -> Self {
        Self {
            modules: json!([]),
            computer_hello: None,
            system_proxy: None,
        }
    }
}

#[derive(Debug, Clone)]
pub enum ControlEvent {
    Connected(ControlReply),
    Frame {
        frame: Value,
        reply: ControlReply,
    },
    InvalidCapabilityCall {
        id: String,
        reply: ControlReply,
    },
    ComputerRequest {
        request: ComputerRequestFrame,
        reply: ControlReply,
    },
    ComputerCancel {
        cancel: ComputerCancel,
        reply: ControlReply,
    },
    Disconnected {
        generation: u64,
    },
}

// The transport constructs refusals from three ASCII identifiers (each at most 128 bytes),
// a JS-safe generation, and fixed protocol fields and messages.
const MAX_OBSERVATION_REFUSAL_BYTES: usize = 1024;

type CheckObservation = Box<dyn Fn() -> Result<Option<Message>, Error> + Send>;

struct ControlFrame {
    message: Message,
    observation: Option<CheckObservation>,
}

impl From<Message> for ControlFrame {
    fn from(message: Message) -> Self {
        Self {
            message,
            observation: None,
        }
    }
}

struct Outgoing {
    frame: ControlFrame,
    _reserved: OwnedSemaphorePermit,
}

#[derive(Debug, Clone)]
pub struct ControlReply {
    generation: u64,
    outgoing: mpsc::Sender<Outgoing>,
    connected: watch::Sender<bool>,
    bytes: Arc<Semaphore>,
}

impl ControlReply {
    fn new(generation: u64) -> (Self, mpsc::Receiver<Outgoing>) {
        let (outgoing, frames) = mpsc::channel(64);
        let (connected, _) = watch::channel(true);
        (
            Self {
                generation,
                outgoing,
                connected,
                bytes: Arc::new(Semaphore::new(MAX_MESSAGE_BYTES)),
            },
            frames,
        )
    }

    pub fn generation(&self) -> u64 {
        self.generation
    }

    pub fn is_connected(&self) -> bool {
        *self.connected.borrow() && !self.outgoing.is_closed()
    }

    /// Fail this generation and interrupt any pending socket write. A stale reply cannot
    /// discharge a request on a later connection.
    pub fn disconnect(&self) {
        self.connected
            .send_if_modified(|connected| std::mem::replace(connected, false));
    }

    pub fn send(&self, frame: Value) -> bool {
        let Some(kind) = message_type(&frame) else {
            return false;
        };
        if !self.is_connected()
            || !matches!(
                kind,
                "capability.reply" | "computer.reply" | "computer.progress" | "shell.presented"
            )
        {
            return false;
        }
        self.enqueue(frame.to_string(), kind == "computer.progress", None)
    }

    pub(crate) fn send_capability_reply(&self, text: String) -> bool {
        self.is_connected() && self.enqueue(text, false, None)
    }

    pub(crate) fn send_observation(
        &self,
        value: Value,
        refuse: impl Fn() -> Option<Value> + Send + 'static,
    ) -> bool {
        if !self.is_connected() {
            return false;
        }
        // The queued closure watches the generation without keeping a sender to its own queue.
        let connected = self.connected.subscribe();
        let check = Box::new(move || {
            if !*connected.borrow() {
                return Err(Error::ConnectionClosed);
            }
            let Some(refusal) = refuse() else {
                return Ok(None);
            };
            let text = refusal.to_string();
            if text.len() > MAX_OBSERVATION_REFUSAL_BYTES {
                return Err(Error::Capacity(CapacityError::MessageTooLong {
                    size: text.len(),
                    max_size: MAX_OBSERVATION_REFUSAL_BYTES,
                }));
            }
            Ok(Some(Message::Text(text.into())))
        });
        self.enqueue(value.to_string(), false, Some(check))
    }

    fn enqueue(&self, text: String, progress: bool, observation: Option<CheckObservation>) -> bool {
        let mut bytes = text.len();
        if observation.is_some() {
            bytes = bytes.max(MAX_OBSERVATION_REFUSAL_BYTES);
        }
        let sent = bytes <= MAX_MESSAGE_BYTES
            && self
                .bytes
                .clone()
                .try_acquire_many_owned(bytes as u32)
                .is_ok_and(|reserved| {
                    self.outgoing
                        .try_send(Outgoing {
                            frame: ControlFrame {
                                message: Message::Text(text.into()),
                                observation,
                            },
                            _reserved: reserved,
                        })
                        .is_ok()
                });
        if !sent && !progress {
            // A terminal reply must either enter the bounded queue or fail the connection so the
            // service reconciles in-flight operations. Progress frames are advisory.
            self.disconnect();
        }
        sent
    }
}

#[derive(Debug)]
pub struct ControlStreamClient {
    announcements: watch::Sender<ControlAnnouncements>,
    task: JoinHandle<()>,
}

impl ControlStreamClient {
    pub fn start(
        state: &Arc<RelayState>,
        announcements: ControlAnnouncements,
        receive: impl Fn(ControlEvent) + Send + Sync + 'static,
    ) -> Self {
        let (announcements, updates) = watch::channel(announcements);
        let task = state
            .runtime
            .spawn(run(state.endpoints(), updates, receive));
        Self {
            announcements,
            task,
        }
    }

    pub fn update(&self, announcements: ControlAnnouncements) {
        self.announcements.send_replace(announcements);
    }

    /// Cancel the live transport and pending reconnects before the shell starts provider cleanup.
    pub fn stop(&self) {
        self.task.abort();
    }
}

impl Drop for ControlStreamClient {
    fn drop(&mut self) {
        self.stop();
    }
}

struct ActiveConnection<'a> {
    reply: &'a ControlReply,
    receive: &'a (dyn Fn(ControlEvent) + Sync),
}

impl Drop for ActiveConnection<'_> {
    fn drop(&mut self) {
        self.reply.disconnect();
        (self.receive)(ControlEvent::Disconnected {
            generation: self.reply.generation,
        });
    }
}

async fn run(
    mut endpoints: watch::Receiver<ServiceConnection>,
    mut updates: watch::Receiver<ControlAnnouncements>,
    receive: impl Fn(ControlEvent) + Send + Sync,
) {
    let mut generation = 0;
    let mut failures: u32 = 0;
    loop {
        let endpoint = { endpoints.borrow_and_update().endpoint.clone() };
        let Some(endpoint) = endpoint else {
            if endpoints.changed().await.is_err() {
                return;
            }
            continue;
        };
        let socket = tokio::select! {
            _ = endpoints.changed() => { failures = 0; continue; },
            socket = service_socket::connect(&endpoint) => socket,
        };
        if let Ok(mut socket) = socket {
            let current = updates.borrow_and_update().clone();
            if announce(&mut ControlSocket(&mut socket), &current, None)
                .await
                .is_ok()
                && !endpoints.has_changed().unwrap_or(true)
            {
                generation += 1;
                let (reply, mut frames) = ControlReply::new(generation);
                let active = ActiveConnection {
                    reply: &reply,
                    receive: &receive,
                };
                let mut connected = reply.connected.subscribe();
                receive(ControlEvent::Connected(reply.clone()));
                let reconnect = tokio::select! {
                    biased;
                    _ = connected.wait_for(|connected| !connected) => false,
                    result = exchange(
                        &mut socket, current, &mut endpoints, &mut updates, &mut frames,
                        &reply, &receive,
                    ) => result,
                };
                drop(active);
                if reconnect {
                    service_socket::close(&mut socket, SERVICE_RESTART, SERVICE_RESTART_REASON)
                        .await;
                    failures = 0;
                    continue;
                }
                failures = 0;
            }
        }
        let delay = Duration::from_millis((250u64 << failures.min(5)).min(5_000));
        tokio::select! {
            _ = endpoints.changed() => { failures = 0; },
            _ = tokio::time::sleep(delay) => { failures = failures.saturating_add(1); },
        }
    }
}

#[cfg(test)]
mod tests;
