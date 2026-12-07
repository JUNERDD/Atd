use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex},
};

use ai_win_core::{
    bridge::generated::Integer,
    relay::ws_filter::{POLICY_VIOLATION, allowed_text},
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot, watch};
use tokio_tungstenite::tungstenite::Message;

use crate::{
    Endpoint, RelayState,
    endpoint::ServiceConnection,
    service_socket::{self, SERVICE_RESTART, SERVICE_RESTART_REASON, ServiceSocket},
};

const MAX_SOCKETS: usize = 16;
const MAX_QUEUED_SENDS: usize = 32;
const MAX_BUFFERED_BYTES: usize = 16 * 1024 * 1024;
// BridgeOutbox accounts for the envelope and up to 64 Unicode scalars in the socket id.
pub(crate) const MAX_ACCOUNTED_FRAME_BYTES: usize =
    service_socket::MAX_MESSAGE_BYTES + 48 + (64 * 4);

#[derive(Debug)]
enum Frame {
    Open,
    Text(String),
    Close(u16, String),
}

impl Frame {
    fn close(code: u16, reason: &str) -> Self {
        Self::Close(code, reason.into())
    }

    fn json(self, id: String) -> Value {
        match self {
            Self::Open => json!({ "kind": "open", "socketId": id }),
            Self::Text(data) => json!({ "kind": "message", "socketId": id, "data": data }),
            Self::Close(code, reason) => {
                json!({ "kind": "close", "socketId": id, "code": code, "reason": reason })
            }
        }
    }
}

#[derive(Default, Debug)]
struct Inbox {
    frames: VecDeque<(String, u64, Frame)>,
    bytes: usize,
}

impl Inbox {
    fn push(&mut self, id: &str, generation: u64, frame: Frame) -> bool {
        if let Frame::Text(text) = &frame {
            if self.bytes != 0 && self.bytes.saturating_add(text.len()) > MAX_BUFFERED_BYTES {
                return false;
            }
            self.bytes += text.len();
        }
        self.frames.push_back((id.to_owned(), generation, frame));
        true
    }
}

#[derive(Debug)]
struct Socket {
    generation: u64,
    send: mpsc::Sender<String>,
    close: oneshot::Sender<Frame>,
}

pub(crate) struct VirtualSocketPipe {
    relay: Arc<RelayState>,
    sockets: HashMap<String, Socket>,
    generation: u64,
    inbox: Arc<Mutex<Inbox>>,
    wake: Arc<dyn Fn() + Send + Sync>,
}

impl VirtualSocketPipe {
    pub fn new(relay: Arc<RelayState>, wake: Arc<dyn Fn() + Send + Sync>) -> Self {
        Self {
            relay,
            sockets: HashMap::new(),
            generation: 0,
            inbox: Arc::default(),
            wake,
        }
    }

    pub fn handle(&mut self, method: &str, params: &Value) -> Option<Value> {
        let id = params.get("socketId")?.as_str()?;
        match method {
            "socket.open" => return self.open(id),
            "socket.send" => {
                if let Some(data) = params.get("data").and_then(Value::as_str) {
                    return self.send(id, data);
                }
            }
            "socket.close" => self.close(
                id,
                params
                    .get("code")
                    .and_then(|value| Integer::deserialize(value).ok())
                    .and_then(|code| u16::try_from(code.0).ok())
                    .unwrap_or(1000),
                params.get("reason").and_then(Value::as_str).unwrap_or(""),
            ),
            _ => {}
        }
        None
    }

    fn open(&mut self, id: &str) -> Option<Value> {
        if self.sockets.contains_key(id) {
            return None;
        }
        if self.sockets.len() >= MAX_SOCKETS {
            return Some(
                Frame::close(POLICY_VIOLATION, "Too many connections.").json(id.to_owned()),
            );
        }
        let mut endpoints = self.relay.endpoints();
        let connection = endpoints.borrow_and_update().clone();
        let Some(endpoint) = connection.endpoint else {
            let (name, reason, close) = connection.unavailable.descriptor();
            return Some(Frame::Close(close, format!("{name}: {reason}")).json(id.to_owned()));
        };
        self.generation += 1;
        let generation = self.generation;
        let (send, outgoing) = mpsc::channel(MAX_QUEUED_SENDS);
        let (close, closing) = oneshot::channel();
        self.sockets.insert(
            id.to_owned(),
            Socket {
                generation,
                send,
                close,
            },
        );
        let inbox = Arc::clone(&self.inbox);
        let wake = Arc::clone(&self.wake);
        let id = id.to_owned();
        self.relay
            .runtime
            .spawn(run(endpoint, endpoints, outgoing, closing, move |frame| {
                if inbox
                    .lock()
                    .expect("socket inbox lock")
                    .push(&id, generation, frame)
                {
                    wake();
                    true
                } else {
                    false
                }
            }));
        None
    }

    fn send(&mut self, id: &str, text: &str) -> Option<Value> {
        let socket = self.sockets.get(id)?;
        let reason = if !allowed_text(text) {
            "Only subscribe and ping are allowed on this stream."
        } else {
            match socket.send.try_send(text.to_owned()) {
                Ok(()) | Err(mpsc::error::TrySendError::Closed(_)) => return None,
                Err(mpsc::error::TrySendError::Full(_)) => {
                    "Too many frames are waiting to be sent."
                }
            }
        };
        self.close(id, POLICY_VIOLATION, reason);
        Some(Frame::close(POLICY_VIOLATION, reason).json(id.to_owned()))
    }

    fn close(&mut self, id: &str, code: u16, reason: &str) {
        if let Some(socket) = self.sockets.remove(id) {
            let code =
                if code == 1000 || (3000..=4999).contains(&code) || matches!(code, 1008 | 1013) {
                    code
                } else {
                    1000
                };
            let _ = socket.close.send(Frame::close(code, reason));
        }
    }

    pub fn drain(&mut self) -> Vec<Value> {
        let frames = {
            let mut inbox = self.inbox.lock().expect("socket inbox lock");
            inbox.bytes = 0;
            std::mem::take(&mut inbox.frames)
        };
        frames
            .into_iter()
            .filter_map(|(id, generation, frame)| {
                if self.sockets.get(&id)?.generation != generation {
                    return None;
                }
                if matches!(frame, Frame::Close(..)) {
                    self.sockets.remove(&id);
                }
                Some(frame.json(id))
            })
            .collect()
    }

    pub fn close_all(&mut self, code: u16, reason: &str) -> Vec<Value> {
        let sockets = std::mem::take(&mut self.sockets);
        *self.inbox.lock().expect("socket inbox lock") = Inbox::default();
        sockets
            .into_iter()
            .map(|(id, socket)| {
                let _ = socket.close.send(Frame::close(code, reason));
                Frame::close(code, reason).json(id)
            })
            .collect()
    }
}

impl Drop for VirtualSocketPipe {
    fn drop(&mut self) {
        self.close_all(1001, "The page went away.");
    }
}

async fn run(
    endpoint: Endpoint,
    mut endpoints: watch::Receiver<ServiceConnection>,
    mut outgoing: mpsc::Receiver<String>,
    mut closing: oneshot::Receiver<Frame>,
    deliver: impl Fn(Frame) -> bool,
) {
    let connection = tokio::select! {
        biased;
        _ = &mut closing => return,
        _ = endpoints.changed() => {
            deliver(Frame::close(SERVICE_RESTART, SERVICE_RESTART_REASON));
            return;
        }
        connection = service_socket::connect(&endpoint) => connection,
    };
    let Ok(mut socket) = connection else {
        deliver(Frame::close(
            1006,
            "Could not open the agent service stream.",
        ));
        return;
    };
    deliver(Frame::Open);
    let (frame, notify) = exchange(
        &mut socket,
        &mut endpoints,
        &mut outgoing,
        &mut closing,
        &deliver,
    )
    .await;
    if let Frame::Close(code, ref reason) = frame {
        if code != 1006 {
            service_socket::close(&mut socket, code, reason).await;
        }
        if notify {
            deliver(frame);
        }
    }
}

async fn exchange(
    socket: &mut ServiceSocket,
    endpoints: &mut watch::Receiver<ServiceConnection>,
    outgoing: &mut mpsc::Receiver<String>,
    closing: &mut oneshot::Receiver<Frame>,
    deliver: &impl Fn(Frame) -> bool,
) -> (Frame, bool) {
    loop {
        tokio::select! {
            biased;
            close = &mut *closing => {
                return (close.unwrap_or_else(|_| Frame::close(1001, "The page went away.")), false);
            }
            _ = endpoints.changed() => {
                return (Frame::close(SERVICE_RESTART, SERVICE_RESTART_REASON), true);
            }
            send = outgoing.recv() => match send {
                Some(send) => {
                    if service_socket::send(socket, Message::Text(send.into())).await.is_err() {
                        break;
                    }
                }
                None => return (Frame::close(1001, "The page went away."), false),
            },
            received = socket.next() => match received {
                Some(Ok(Message::Text(text))) => {
                    if !deliver(Frame::Text(text.to_string())) {
                        return (Frame::close(1013, "The renderer stream fell behind."), true);
                    }
                }
                Some(Ok(Message::Close(Some(close)))) => {
                    let _ = socket.flush().await;
                    return (Frame::Close(u16::from(close.code), close.reason.to_string()), true);
                }
                Some(Ok(Message::Close(None))) => {
                    let _ = socket.flush().await;
                    return (Frame::close(1000, ""), true);
                }
                Some(Ok(Message::Binary(_))) => {
                    return (Frame::close(1003, "Binary frames are not relayed."), true);
                }
                Some(Ok(_)) => {}
                _ => break,
            }
        }
    }
    (Frame::close(1006, "The agent service stream ended."), true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn admits_one_full_size_frame_with_metadata_then_applies_backpressure() {
        let mut inbox = Inbox::default();
        let socket_id = "🟢".repeat(64);
        let frame = "x".repeat(service_socket::MAX_MESSAGE_BYTES);
        assert!(inbox.push(&socket_id, 1, Frame::Open));
        assert!(inbox.push(&socket_id, 1, Frame::Text(frame)));
        assert_eq!(
            inbox.bytes + socket_id.len() + 48,
            MAX_ACCOUNTED_FRAME_BYTES
        );
        assert!(!inbox.push(&socket_id, 1, Frame::Text("another".into())));
        assert!(inbox.push(&socket_id, 1, Frame::close(1013, "fell behind")));
    }
}
