use std::{
    pin::Pin,
    sync::atomic::{AtomicBool, Ordering},
    task::{Context, Poll},
    time::Duration,
};

use futures_util::{Sink, Stream, StreamExt};
use serde_json::{Value, json};
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::tungstenite::{Error, Message};

use super::{ControlAnnouncements, ControlEvent, ControlFrame, ControlReply, Outgoing};
use crate::{
    control_frames::{
        computer_binding_changed, computer_frame, is_control_frame, message_type,
        unreadable_call_id,
    },
    endpoint::ServiceConnection,
    service_socket,
};

// SplitSink stages an item before polling the underlying sink for readiness. Check inside
// this adapter so the observation is still revocable while the actual WebSocket is blocked.
pub(super) struct ControlSocket<S>(pub(super) S);

impl<S: Stream + Unpin> Stream for ControlSocket<S> {
    type Item = S::Item;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        Pin::new(&mut self.0).poll_next(cx)
    }
}

impl<S: Sink<Message, Error = Error> + Unpin> Sink<ControlFrame> for ControlSocket<S> {
    type Error = Error;

    fn poll_ready(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<(), Error>> {
        Pin::new(&mut self.0).poll_ready(cx)
    }

    fn start_send(mut self: Pin<&mut Self>, frame: ControlFrame) -> Result<(), Error> {
        let refusal = match &frame.observation {
            Some(check) => check()?,
            None => None,
        };
        Pin::new(&mut self.0).start_send(refusal.unwrap_or(frame.message))
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<(), Error>> {
        Pin::new(&mut self.0).poll_flush(cx)
    }

    fn poll_close(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<(), Error>> {
        Pin::new(&mut self.0).poll_close(cx)
    }
}

pub(super) async fn exchange(
    socket: &mut (impl Sink<Message, Error = Error> + Stream<Item = Result<Message, Error>> + Unpin),
    current: ControlAnnouncements,
    endpoints: &mut watch::Receiver<ServiceConnection>,
    updates: &mut watch::Receiver<ControlAnnouncements>,
    frames: &mut mpsc::Receiver<Outgoing>,
    reply: &ControlReply,
    receive: &impl Fn(ControlEvent),
) -> bool {
    let (sink, source) = ControlSocket(socket).split();
    let awaiting_pong = AtomicBool::new(false);
    // Both directions run on this connection. If the peer stops reading a large reply, its
    // cancellation can still reach the worker while the bounded socket write waits for space.
    tokio::select! {
        _ = endpoints.changed() => true,
        reconnect = write(sink, current, updates, frames, &awaiting_pong) => reconnect,
        () = read(source, reply, receive, &awaiting_pong) => false,
    }
}

async fn write(
    mut sink: impl Sink<ControlFrame> + Unpin,
    mut current: ControlAnnouncements,
    updates: &mut watch::Receiver<ControlAnnouncements>,
    frames: &mut mpsc::Receiver<Outgoing>,
    awaiting_pong: &AtomicBool,
) -> bool {
    let interval = Duration::from_secs(60);
    let mut pings = tokio::time::interval_at(tokio::time::Instant::now() + interval, interval);
    loop {
        tokio::select! {
            changed = updates.changed() => {
                if changed.is_err() { return false; }
                let next = updates.borrow_and_update().clone();
                if next.modules != current.modules
                    || computer_binding_changed(
                        current.computer_hello.as_ref(), next.computer_hello.as_ref()
                    )
                { return true; }
                if announce(&mut sink, &next, Some(&current)).await.is_err() { return false; }
                current = next;
            }
            _ = pings.tick() => {
                if awaiting_pong.swap(true, Ordering::Relaxed)
                    || send_json(&mut sink, &json!({"type":"ping"})).await.is_err() {
                    return false;
                }
            }
            message = frames.recv() => {
                let Some(message) = message else { return false };
                if service_socket::send(&mut sink, message.frame).await.is_err() {
                    return false;
                }
            }
        }
    }
}

async fn read(
    mut source: impl Stream<Item = Result<Message, Error>> + Unpin,
    reply: &ControlReply,
    receive: &impl Fn(ControlEvent),
    awaiting_pong: &AtomicBool,
) {
    while let Some(Ok(packet)) = source.next().await {
        tokio::task::consume_budget().await;
        let text = match packet {
            Message::Text(text) => text,
            Message::Close(_) => return,
            _ => continue,
        };
        let Ok(frame) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        if message_type(&frame) == Some("pong") {
            awaiting_pong.store(false, Ordering::Relaxed);
            continue;
        }
        match computer_frame(&text, &frame, reply) {
            Ok(Some(event)) => {
                receive(event);
                continue;
            }
            Err(()) => return,
            Ok(None) => {}
        }
        if let Some(id) = unreadable_call_id(&text, &frame) {
            receive(ControlEvent::InvalidCapabilityCall {
                id: id.into(),
                reply: reply.clone(),
            });
            continue;
        }
        if is_control_frame(&text, &frame) {
            receive(ControlEvent::Frame {
                frame,
                reply: reply.clone(),
            });
        }
    }
}

pub(super) async fn announce(
    socket: &mut (impl Sink<ControlFrame> + Unpin),
    current: &ControlAnnouncements,
    previous: Option<&ControlAnnouncements>,
) -> Result<(), ()> {
    if previous.is_none() {
        send_json(
            socket,
            &json!({
                "type": "subscribe", "epoch": 0, "seq": 0, "taskIds": [],
                "status": true, "taskActivity": true
            }),
        )
        .await?;
        send_json(
            socket,
            &json!({"type":"capability.declare","modules":current.modules}),
        )
        .await?;
    }
    if let Some(hello) = &current.computer_hello
        && message_type(hello) == Some("computer.hello")
        && previous.and_then(|old| old.computer_hello.as_ref()) != Some(hello)
    {
        send_json(socket, hello).await?;
    }
    if let Some(proxy) = &current.system_proxy
        && message_type(proxy) == Some("system.proxy")
        && previous.and_then(|old| old.system_proxy.as_ref()) != Some(proxy)
    {
        send_json(socket, proxy).await?;
    }
    Ok(())
}

async fn send_json(
    socket: &mut (impl Sink<ControlFrame> + Unpin),
    frame: &Value,
) -> Result<(), ()> {
    service_socket::send(socket, Message::Text(frame.to_string().into()).into()).await
}
