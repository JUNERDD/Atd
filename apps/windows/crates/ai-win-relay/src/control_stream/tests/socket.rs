use super::*;
use crate::Endpoint;
use crate::service_operations::ServiceCalls;
use futures_util::{SinkExt, StreamExt};
use tokio::{
    io::AsyncReadExt,
    net::{TcpListener, TcpStream},
    sync::Notify,
};
use tokio_tungstenite::{
    WebSocketStream, accept_hdr_async,
    tungstenite::handshake::server::{Request, Response},
};

mod retirement;
mod service_operations;

struct Fixture {
    relay: Arc<RelayState>,
    inbox: ComputerInbox,
    calls: ServiceCalls,
    wake: Arc<Notify>,
    client: ControlStreamClient,
    connection: watch::Receiver<Option<ControlReply>>,
    reply: ControlReply,
    socket: WebSocketStream<TcpStream>,
    listener: TcpListener,
}

impl Fixture {
    async fn connect() -> Self {
        Self::connect_with_computer(true).await
    }

    async fn connect_with_computer(enabled: bool) -> Self {
        let relay = RelayState::new().unwrap();
        let service = bind_endpoint(&relay, 1).await;
        let inbox = ComputerInbox::default();
        let receiver = inbox.clone();
        let calls = ServiceCalls::default();
        let tracker = calls.clone();
        let wake = Arc::new(Notify::new());
        let incoming = Arc::clone(&wake);
        let (connected, mut connection) = watch::channel(None);
        let client = ControlStreamClient::start(
            &relay,
            ControlAnnouncements {
                computer_hello: enabled.then(|| {
                    json!({"type":"computer.hello","host":{
                        "hostId":"host","hostGeneration":2,"protocol":12,"lockHeld":true,
                        "profiles":[],"unsettled":[]
                    }})
                }),
                ..ControlAnnouncements::default()
            },
            move |event| {
                if !receiver.observe(&event, enabled) {
                    tracker.observe(&event);
                }
                if let ControlEvent::Connected(reply) = &event {
                    connected.send_replace(Some(reply.clone()));
                }
                incoming.notify_one();
            },
        );
        let socket = accept_socket(&service, enabled).await;
        let reply = connection
            .wait_for(Option::is_some)
            .await
            .unwrap()
            .clone()
            .unwrap();
        Self {
            relay,
            inbox,
            calls,
            wake,
            client,
            connection,
            reply,
            socket,
            listener: service,
        }
    }

    async fn reconnect(&mut self) {
        let generation = self.reply.generation() + 1;
        let service = bind_endpoint(&self.relay, generation).await;
        self.socket = accept_socket(&service, false).await;
        self.listener = service;
        self.reply = self
            .connection
            .wait_for(|reply| reply.as_ref().is_some_and(|r| r.generation() == generation))
            .await
            .unwrap()
            .clone()
            .unwrap();
    }

    async fn send(&mut self, frame: Value) {
        self.socket
            .send(Message::Text(frame.to_string().into()))
            .await
            .unwrap();
    }

    async fn request(&mut self, id: &str, run: &str, operation: &str) -> ComputerRequest {
        self.send(request_json(id, run, operation)).await;
        loop {
            if let Some(request) = self
                .inbox
                .drain()
                .into_iter()
                .find_map(|event| match event {
                    ComputerEvent::Request(request) => Some(request),
                    _ => None,
                })
            {
                return request;
            }
            self.wake.notified().await;
        }
    }
}

async fn bind_endpoint(relay: &RelayState, epoch: u64) -> TcpListener {
    let service = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = Endpoint::new(
        &format!("http://{}", service.local_addr().unwrap()),
        "fixture-session",
        "fixture-service",
        epoch,
    )
    .unwrap();
    relay.set_endpoint(Some(endpoint));
    service
}

async fn accept_socket(service: &TcpListener, computer: bool) -> WebSocketStream<TcpStream> {
    let (stream, _) = service.accept().await.unwrap();
    let mut socket = accept_hdr_async(stream, |request: &Request, mut response: Response| {
        assert_eq!(request.uri().path(), "/v1/stream");
        assert_eq!(request.headers()["authorization"], "Bearer fixture-session");
        assert_eq!(request.headers()["sec-websocket-protocol"], "ai.v1");
        response
            .headers_mut()
            .insert("sec-websocket-protocol", "ai.v1".parse().unwrap());
        Ok(response)
    })
    .await
    .unwrap();
    for kind in ["subscribe", "capability.declare"]
        .into_iter()
        .chain(computer.then_some("computer.hello"))
    {
        assert_eq!(read_json(&mut socket).await["type"], kind);
    }
    socket
}

async fn read_json(socket: &mut WebSocketStream<TcpStream>) -> Value {
    let Message::Text(text) = socket.next().await.unwrap().unwrap() else {
        panic!("expected text")
    };
    serde_json::from_str(&text).unwrap()
}

#[tokio::test]
async fn socket_without_computer_tracks_reconnect_and_shutdown() {
    tokio::time::timeout(Duration::from_secs(10), async {
        let mut fixture = Fixture::connect_with_computer(false).await;
        assert!(matches!(
            fixture.inbox.drain().as_slice(),
            [ComputerEvent::Connected { generation: 1 }]
        ));
        fixture
            .send(json!({"type":"computer.cancel","runId":"run","reason":"revoked"}))
            .await;
        fixture.send(request_json("id", "run", "op")).await;
        let reply = read_json(&mut fixture.socket).await;
        assert_eq!(reply["type"], "computer.reply");
        assert_eq!(reply["reply"]["requestId"], "id");
        assert_eq!(reply["reply"]["error"]["code"], "hostUnavailable");
        assert!(fixture.inbox.drain().is_empty());

        let old = fixture.reply.clone();
        fixture.reconnect().await;
        fixture.reconnect().await;
        assert!(!old.is_connected());
        assert!(matches!(
            fixture.inbox.drain().as_slice(),
            [
                ComputerEvent::Disconnected { generation: 1 },
                ComputerEvent::Connected { generation: 3 }
            ]
        ));
        assert!(fixture.inbox.drain().is_empty());

        fixture.inbox.close();
        assert!(matches!(
            fixture.inbox.drain().as_slice(),
            [ComputerEvent::Disconnected { generation: 3 }]
        ));
        assert!(matches!(
            fixture.socket.next().await,
            None | Some(Err(_) | Ok(Message::Close(_)))
        ));
        assert!(!fixture.reply.is_connected());
        assert!(fixture.inbox.drain().is_empty());
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn authenticated_socket_cancels_without_an_sta_drain_and_aborts_in_flight_on_drop() {
    tokio::time::timeout(Duration::from_secs(10), async {
        let mut fixture = Fixture::connect().await;
        let work = fixture.request("id", "run", "op").await;
        let token = work.cancellation().clone();
        fixture.send(json!({"type":"computer.cancel","runId":"run","operationId":"op","reason":"shuttingDown"})).await;
        assert_eq!(
            tokio::task::spawn_blocking(move || token.wait_timeout(Duration::from_secs(5))).await.unwrap(),
            Some(ComputerStop::Service(ComputerCancelReason::ShuttingDown))
        );
        assert!(work.complete(Err(json!({"code":"cancelled","message":"stopped"}))));
        let Message::Text(text) = fixture.socket.next().await.unwrap().unwrap() else { panic!("expected reply") };
        let reply = serde_json::from_str::<Value>(&text).unwrap();
        assert_eq!(reply["type"], "computer.reply");
        assert_eq!(reply["reply"]["requestId"], "id");
        assert_eq!(reply["reply"]["serviceEpoch"], "epoch");
        assert!(matches!(fixture.inbox.drain().as_slice(), [ComputerEvent::Cancelled { cancel, .. }]
            if cancel.reason == ComputerCancelReason::ShuttingDown));

        let work = fixture.request("next", "run-2", "same-op").await;
        let token = work.cancellation().clone();
        drop(fixture.client);
        assert_eq!(
            tokio::task::spawn_blocking(move || token.wait_timeout(Duration::from_secs(5))).await.unwrap(),
            Some(ComputerStop::Disconnected)
        );
        assert!(!work.complete(Ok(json!({"kind":"status","records":[]}))));
        assert!(matches!(fixture.inbox.drain().as_slice(), [ComputerEvent::Disconnected { .. }]));
    }).await.unwrap();
}

#[tokio::test]
async fn authenticated_socket_cancels_lease_holder_while_writer_is_stalled() {
    tokio::time::timeout(Duration::from_secs(10), async {
        let mut fixture = Fixture::connect().await;
        let work = fixture.request("id", "run", "op").await;
        let devices = DeviceArbiter::default();
        let lease = devices.claim(&[DeviceResource::ForegroundInput]).unwrap();

        const BODY_BYTES: usize = 32 * 1024 * 1024;
        assert!(work.progress(json!({"fixture":"x".repeat(BODY_BYTES)})));
        let available_during_write = fixture.reply.bytes.available_permits();
        assert!(available_during_write < MAX_MESSAGE_BYTES - BODY_BYTES);

        // Read only the masked WebSocket header. This proves the writer started its frame;
        // leaving the payload unread keeps the TCP receive window and the writer backpressured.
        let mut header = [0_u8; 14];
        fixture.socket.get_mut().read_exact(&mut header).await.unwrap();
        assert_eq!(header[..2], [0x81, 0xff]);
        assert!(u64::from_be_bytes(header[2..10].try_into().unwrap()) > BODY_BYTES as u64);

        assert!(devices.claim(&[DeviceResource::ForegroundInput]).is_err());
        let worker = tokio::task::spawn_blocking(move || {
            let reason = work.cancellation().wait_timeout(Duration::from_secs(2));
            drop(lease);
            (reason, work)
        });
        fixture.send(json!({"type":"computer.cancel","runId":"run","operationId":"op","reason":"revoked"})).await;
        let (reason, work) = worker.await.unwrap();
        assert_eq!(reason, Some(ComputerStop::Service(ComputerCancelReason::Revoked)));
        assert!(devices.claim(&[DeviceResource::ForegroundInput]).is_ok());
        assert_eq!(fixture.reply.bytes.available_permits(), available_during_write);
        assert!(fixture.reply.is_connected());
        assert!(work.complete(Err(json!({"code":"cancelled","message":"revoked"}))));
    }).await.unwrap();
}
