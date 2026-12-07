use super::*;
use std::{
    future::Future,
    pin::Pin,
    sync::atomic::{AtomicBool, AtomicUsize, Ordering},
    task::{Context, Poll},
};

use futures_util::{Sink, Stream};
use tokio::sync::oneshot;
use tokio_tungstenite::tungstenite::Error;

struct Gate {
    release: Option<oneshot::Receiver<()>>,
    waiting: Option<oneshot::Sender<()>>,
}

impl Gate {
    fn closed() -> (Self, oneshot::Receiver<()>, oneshot::Sender<()>) {
        let (release, open) = oneshot::channel();
        let (waiting, blocked) = oneshot::channel();
        (
            Self {
                release: Some(open),
                waiting: Some(waiting),
            },
            blocked,
            release,
        )
    }

    fn poll(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Error>> {
        if let Some(release) = &mut self.release {
            if Pin::new(release).poll(cx).is_pending() {
                if let Some(waiting) = self.waiting.take() {
                    let _ = waiting.send(());
                }
                return Poll::Pending;
            }
            self.release = None;
        }
        Poll::Ready(Ok(()))
    }
}

struct BlockedSocket {
    ready: Gate,
    flush: Gate,
    inbound: mpsc::UnboundedReceiver<Message>,
    accepted: mpsc::UnboundedSender<Message>,
}

impl Stream for BlockedSocket {
    type Item = Result<Message, Error>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.inbound.poll_recv(cx).map(|item| item.map(Ok))
    }
}

impl Sink<Message> for BlockedSocket {
    type Error = Error;

    fn poll_ready(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<(), Error>> {
        self.ready.poll(cx)
    }

    fn start_send(self: Pin<&mut Self>, frame: Message) -> Result<(), Error> {
        self.accepted
            .send(frame)
            .map_err(|_| Error::ConnectionClosed)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<(), Error>> {
        self.flush.poll(cx)
    }

    fn poll_close(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Result<(), Error>> {
        Poll::Ready(Ok(()))
    }
}

async fn accepted(frames: &mut mpsc::UnboundedReceiver<Message>) -> Value {
    let Message::Text(text) = frames.recv().await.unwrap() else {
        panic!("expected text")
    };
    serde_json::from_str(&text).unwrap()
}

async fn exercise(
    socket: &mut BlockedSocket,
    inbox: &ComputerInbox,
    reply: &ControlReply,
    frames: &mut mpsc::Receiver<Outgoing>,
) {
    let relay = RelayState::new().unwrap();
    let mut endpoints = relay.endpoints();
    let current = ControlAnnouncements::default();
    let (_announcements, mut updates) = watch::channel(current.clone());
    let receive = |event| {
        inbox.observe(&event, true);
    };
    let active = ActiveConnection {
        reply,
        receive: &receive,
    };
    let mut connected = reply.connected.subscribe();
    tokio::select! {
        biased;
        _ = connected.wait_for(|connected| !connected) => {},
        reconnect = exchange(socket, current, &mut endpoints, &mut updates, frames, reply, &receive) => {
            assert!(!reconnect);
        }
    }
    drop(active);
}

fn observation() -> Value {
    json!({"kind":"screenContext","sources":[{"base64":"fixture-pixels","label":"fixture-source"}]})
}

fn assert_refusal(frame: &Value, id: &str, code: &str) {
    assert_eq!(frame["type"], "computer.reply");
    assert_eq!(frame["reply"]["requestId"], id);
    assert_eq!(frame["reply"]["hostId"], "host");
    assert_eq!(frame["reply"]["hostGeneration"], 2);
    assert_eq!(frame["reply"]["serviceEpoch"], "epoch");
    assert_eq!(frame["reply"]["ok"], false);
    assert_eq!(frame["reply"]["error"]["code"], code);
    assert!(frame["reply"].get("value").is_none());
    assert!(!frame.to_string().contains("fixture-"));
}

#[tokio::test]
async fn source_is_rechecked_after_underlying_socket_readiness() {
    tokio::time::timeout(Duration::from_secs(5), async {
        let inbox = ComputerInbox::default();
        let (reply, mut frames) = ControlReply::new(7);
        open(&inbox, &reply);
        let work = admit(&inbox, &reply, "source", "run", "op");
        let current = Arc::new(AtomicBool::new(true));
        let checks = Arc::new(AtomicUsize::new(0));
        let (guard_current, guard_checks) = (current.clone(), checks.clone());
        assert!(work.complete_observation(
            observation(),
            Arc::new(move || {
                guard_checks.fetch_add(1, Ordering::Relaxed);
                guard_current.load(Ordering::Acquire)
            })
        ));

        let (ready, waiting_for_ready, allow_ready) = Gate::closed();
        let (flush, waiting_for_flush, allow_flush) = Gate::closed();
        let (send, inbound) = mpsc::unbounded_channel();
        let (sink, mut wire) = mpsc::unbounded_channel();
        let mut socket = BlockedSocket {
            ready,
            flush,
            inbound,
            accepted: sink,
        };
        let test = async {
            waiting_for_ready.await.unwrap();
            assert_eq!(checks.load(Ordering::Relaxed), 0);
            assert!(wire.try_recv().is_err());
            let reserved = reply.bytes.available_permits();
            assert!(reserved < MAX_MESSAGE_BYTES);
            current.store(false, Ordering::Release);
            allow_ready.send(()).unwrap();
            waiting_for_flush.await.unwrap();
            assert_eq!(checks.load(Ordering::Relaxed), 1);
            assert_eq!(reply.bytes.available_permits(), reserved);
            assert_refusal(&accepted(&mut wire).await, "source", "cancelled");
            let ordinary = admit(&inbox, &reply, "ordinary", "run", "other-op");
            assert!(ordinary.complete(Ok(json!({"kind":"action","dispatched":true}))));
            allow_flush.send(()).unwrap();
            let frame = accepted(&mut wire).await;
            assert_eq!(frame["reply"]["requestId"], "ordinary");
            assert_eq!(frame["reply"]["value"]["dispatched"], true);
            assert!(wire.try_recv().is_err());
            send.send(Message::Close(None)).unwrap();
        };
        tokio::join!(exercise(&mut socket, &inbox, &reply, &mut frames), test);
        assert_eq!(reply.bytes.available_permits(), MAX_MESSAGE_BYTES);
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn queued_cancel_keeps_its_run_and_operation_during_another_frames_flush() {
    tokio::time::timeout(Duration::from_secs(5), async {
        let inbox = ComputerInbox::default();
        let (reply, mut frames) = ControlReply::new(7);
        open(&inbox, &reply);
        let work = admit(&inbox, &reply, "first", "run", "ordinary");
        assert!(work.complete(Ok(json!({"kind":"action","dispatched":true}))));

        let (ready, _waiting_for_ready, allow_ready) = Gate::closed();
        allow_ready.send(()).unwrap();
        let (flush, waiting_for_flush, allow_flush) = Gate::closed();
        let (send, inbound) = mpsc::unbounded_channel();
        let (sink, mut wire) = mpsc::unbounded_channel();
        let mut socket = BlockedSocket { ready, flush, inbound, accepted: sink };
        let test = async {
            waiting_for_flush.await.unwrap();
            assert_eq!(accepted(&mut wire).await["reply"]["requestId"], "first");
            let cancelled = admit(&inbox, &reply, "cancel", "run", "op");
            let signal = cancelled.cancellation().clone();
            assert!(cancelled.complete_observation(observation(), Arc::new(|| true)));
            let other_run = admit(&inbox, &reply, "other-run", "other", "op");
            assert!(other_run.complete_observation(observation(), Arc::new(|| true)));
            let other_operation = admit(&inbox, &reply, "other-op", "run", "different");
            assert!(other_operation.complete_observation(observation(), Arc::new(|| true)));
            send.send(Message::Text(json!({"type":"computer.cancel","runId":"run","operationId":"op","reason":"timedOut"}).to_string().into())).unwrap();
            assert_eq!(
                tokio::task::spawn_blocking(move || signal.wait_timeout(Duration::from_secs(2))).await.unwrap(),
                Some(ComputerStop::Service(ComputerCancelReason::TimedOut))
            );
            assert!(wire.try_recv().is_err());
            allow_flush.send(()).unwrap();
            assert_refusal(&accepted(&mut wire).await, "cancel", "timeout");
            for id in ["other-run", "other-op"] {
                let frame = accepted(&mut wire).await;
                assert_eq!(frame["reply"]["requestId"], id);
                assert_eq!(frame["reply"]["value"], observation());
            }
            assert!(wire.try_recv().is_err());
            send.send(Message::Close(None)).unwrap();
        };
        tokio::join!(exercise(&mut socket, &inbox, &reply, &mut frames), test);
        assert_eq!(reply.bytes.available_permits(), MAX_MESSAGE_BYTES);
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn queued_observations_are_discarded_on_peer_close_and_shell_shutdown() {
    for shell_shutdown in [false, true] {
        tokio::time::timeout(Duration::from_secs(5), async {
            let inbox = ComputerInbox::default();
            let (reply, mut frames) = ControlReply::new(7);
            open(&inbox, &reply);
            let work = admit(&inbox, &reply, "beyond-close", "run", "op");
            let checks = Arc::new(AtomicUsize::new(0));
            let guard = checks.clone();
            assert!(work.complete_observation(
                observation(),
                Arc::new(move || {
                    guard.fetch_add(1, Ordering::Relaxed);
                    true
                })
            ));
            let queued = admit(&inbox, &reply, "queued", "run", "next-op");
            let signal = queued.cancellation().clone();
            assert!(queued.complete_observation(observation(), Arc::new(|| panic!("stale guard"))));

            let (ready, waiting_for_ready, _allow_ready) = Gate::closed();
            let (flush, _waiting_for_flush, _allow_flush) = Gate::closed();
            let (send, inbound) = mpsc::unbounded_channel();
            let (sink, mut wire) = mpsc::unbounded_channel();
            let mut socket = BlockedSocket {
                ready,
                flush,
                inbound,
                accepted: sink,
            };
            let test = async {
                waiting_for_ready.await.unwrap();
                if shell_shutdown {
                    inbox.close();
                } else {
                    send.send(Message::Close(None)).unwrap();
                }
            };
            tokio::join!(exercise(&mut socket, &inbox, &reply, &mut frames), test);
            drop(frames);
            assert!(wire.try_recv().is_err());
            assert_eq!(checks.load(Ordering::Relaxed), 0);
            assert_eq!(Arc::strong_count(&checks), 1);
            assert_eq!(reply.bytes.available_permits(), MAX_MESSAGE_BYTES);
            assert_eq!(
                signal.reason(),
                Some(if shell_shutdown {
                    ComputerStop::ShellShutdown
                } else {
                    ComputerStop::Disconnected
                })
            );
            assert!(!reply.is_connected());
        })
        .await
        .unwrap();
    }
}
