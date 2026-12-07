use super::*;
use ai_win_relay::{
    Endpoint, RelayState,
    control_stream::{ControlAnnouncements, ControlStreamClient},
};
use futures_util::{SinkExt, StreamExt};
use std::{
    cell::{Cell, RefCell},
    time::Duration,
};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::mpsc::{UnboundedReceiver, unbounded_channel},
};
use tokio_tungstenite::{
    WebSocketStream, accept_hdr_async,
    tungstenite::{
        Message,
        handshake::server::{Request, Response},
    },
};

mod snapshots;

struct Service {
    relay: Arc<RelayState>,
    events: UnboundedReceiver<ControlEvent>,
    control: ControlStreamClient,
}

impl Service {
    fn start() -> Self {
        let relay = RelayState::new().unwrap();
        let (tx, events) = unbounded_channel();
        let control =
            ControlStreamClient::start(&relay, ControlAnnouncements::default(), move |event| {
                let _ = tx.send(event);
            });
        Self {
            relay,
            events,
            control,
        }
    }

    async fn next(&mut self) -> ControlEvent {
        self.events.recv().await.unwrap()
    }

    async fn connect(&self, epoch: u64) -> WebSocketStream<TcpStream> {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = Endpoint::new(
            &format!("http://{}", listener.local_addr().unwrap()),
            "lifecycle-test-token",
            "lifecycle-test-service",
            epoch,
        )
        .unwrap();
        self.relay.set_endpoint(Some(endpoint));
        let (tcp, _) = listener.accept().await.unwrap();
        let mut socket = accept_hdr_async(tcp, |request: &Request, mut response: Response| {
            assert_eq!(request.uri().path(), "/v1/stream");
            assert_eq!(
                request.headers()["authorization"],
                "Bearer lifecycle-test-token"
            );
            response
                .headers_mut()
                .insert("sec-websocket-protocol", "ai.v1".parse().unwrap());
            Ok(response)
        })
        .await
        .unwrap();
        assert_eq!(read(&mut socket).await["type"], "subscribe");
        assert_eq!(read(&mut socket).await["type"], "capability.declare");
        socket
    }

    async fn frame(
        &mut self,
        socket: &mut WebSocketStream<TcpStream>,
        frame: Value,
    ) -> ControlEvent {
        socket
            .send(Message::Text(frame.to_string().into()))
            .await
            .unwrap();
        self.next().await
    }
}

async fn read(socket: &mut WebSocketStream<TcpStream>) -> Value {
    let Message::Text(text) = socket.next().await.unwrap().unwrap() else {
        panic!("expected text");
    };
    serde_json::from_str(&text).unwrap()
}

fn capability_call(id: &str) -> Value {
    json!({"type":"capability.call","call":{"id":id,"op":"clipboard.read",
        "consumer":{"kind":"renderer"},"input":{}}})
}

fn presentation(id: &str) -> Value {
    json!({"type":"shell.present","id":id,"request":{"kind":"plugin","pluginId":"example"}})
}

fn connection(event: ComputerEvent) -> ServiceConnectionChange {
    match event {
        ComputerEvent::Connected { generation } => ServiceConnectionChange::Connected(generation),
        ComputerEvent::Disconnected { generation } => {
            ServiceConnectionChange::Disconnected(generation)
        }
        other => panic!("unexpected event without a computer provider: {other:?}"),
    }
}

#[tokio::test]
async fn full_frame_queue_keeps_busy_responses_and_immediate_disconnect_cleanup() {
    tokio::time::timeout(Duration::from_secs(10), async {
        let mut service = Service::start();
        let mut socket = service.connect(1).await;
        let calls = Calls::default();
        let (inbox, receive) = Inbox::new(calls.clone(), false, Arc::new(|| {}));
        let connected = service.next().await;
        let ControlEvent::Connected(reply) = &connected else {
            panic!("missing connection")
        };
        let reply = reply.clone();
        receive(connected);
        let mut seen = Vec::new();
        inbox.drain(|event| seen.push(connection(event)), |_, _| unreachable!());
        assert_eq!(seen, [ServiceConnectionChange::Connected(1)]);

        for id in ["cancelled", "disconnect"] {
            receive(service.frame(&mut socket, capability_call(id)).await);
        }
        let cancelled = calls.invocation(&reply, "cancelled").unwrap();
        let disconnected = calls.invocation(&reply, "disconnect").unwrap();
        for index in 2..FRAME_CAPACITY {
            let frame = presentation(&format!("queued-{index}"));
            receive(service.frame(&mut socket, frame).await);
        }
        receive(
            service
                .frame(&mut socket, capability_call("overflow"))
                .await,
        );
        let busy = read(&mut socket).await;
        assert_eq!(busy["id"], "overflow");
        assert_eq!(busy["error"]["code"], "busy");
        assert!(calls.invocation(&reply, "overflow").is_none());
        receive(
            service
                .frame(
                    &mut socket,
                    json!({"type":"capability.cancel","id":"cancelled"}),
                )
                .await,
        );
        assert!(!cancelled.is_active());
        assert!(disconnected.is_active());

        service.relay.set_endpoint(None);
        receive(service.next().await);
        assert!(!disconnected.is_active());
        assert!(calls.invocation(&reply, "disconnect").is_none());
        inbox.drain(
            |event| seen.push(connection(event)),
            |_, _| panic!("stale frame"),
        );
        assert_eq!(
            seen,
            [
                ServiceConnectionChange::Connected(1),
                ServiceConnectionChange::Disconnected(1)
            ]
        );
        inbox.close();
        service.control.stop();
        inbox.drain_closed(|event| panic!("extra cleanup: {event:?}"));
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn reconnect_between_priority_and_frame_drains_announces_before_the_frame() {
    tokio::time::timeout(Duration::from_secs(10), async {
        let mut service = Service::start();
        let _old_socket = service.connect(1).await;
        let calls = Calls::default();
        let (inbox, receive) = Inbox::new(calls.clone(), false, Arc::new(|| {}));
        receive(service.next().await);
        let seen = RefCell::new(Vec::new());
        inbox.drain(
            |event| seen.borrow_mut().push(connection(event)),
            |_, _| unreachable!(),
        );

        let mut socket = service.connect(2).await;
        receive(service.next().await); // Generation 1 ended.
        let new = service.next().await;
        let frame = service
            .frame(
                &mut socket,
                json!({"type":"status","running":1,"attention":2}),
            )
            .await;
        let call = service.frame(&mut socket, capability_call("after-reconnect")).await;
        let mut incoming = Some((new, frame, call));
        let received_status = Cell::new(false);
        inbox.drain(
            |event| {
                let change = connection(event);
                seen.borrow_mut().push(change);
                // Model the relay publishing a new connection and its first frame while the STA is
                // still handling generation 1's cleanup, before it takes the ordinary frame batch.
                if let Some((new, frame, call)) = incoming.take() {
                    assert_eq!(change, ServiceConnectionChange::Disconnected(1));
                    receive(new);
                    receive(frame);
                    receive(call);
                }
            },
            |frame, reply| {
                assert_eq!(reply.generation(), 2);
                assert_eq!(
                    seen.borrow().last(),
                    Some(&ServiceConnectionChange::Connected(2))
                );
                if frame["type"] == "status" {
                    assert_eq!(frame["attention"], 2);
                    received_status.set(true);
                } else {
                    assert_eq!(frame["call"]["id"], "after-reconnect");
                    assert!(calls.invocation(reply, "after-reconnect").unwrap().is_active());
                    calls.finish(reply.generation(), "after-reconnect");
                    assert!(reply.send(json!({"type":"capability.reply","id":"after-reconnect","ok":true,"value":{"text":"fixture"}})));
                }
            },
        );
        assert!(received_status.get());
        assert_eq!(read(&mut socket).await["id"], "after-reconnect");
        inbox.close();
        service.control.stop();
        assert!(matches!(socket.next().await, None | Some(Err(_) | Ok(Message::Close(_)))));
        assert_eq!(seen.borrow().last(), Some(&ServiceConnectionChange::Connected(2)));
        inbox.drain_closed(|event| seen.borrow_mut().push(connection(event)));
        inbox.close();
        service.control.stop();
        inbox.drain_closed(|event| panic!("extra cleanup: {event:?}"));
        assert_eq!(
            seen.into_inner(),
            [
                ServiceConnectionChange::Connected(1),
                ServiceConnectionChange::Disconnected(1),
                ServiceConnectionChange::Connected(2),
                ServiceConnectionChange::Disconnected(2),
            ]
        );
    })
    .await
    .unwrap();
}
