use std::{sync::Arc, time::Duration};

use futures_util::{SinkExt, StreamExt};
use serde_json::json;
use tokio::{net::TcpListener, sync::Notify};
use tokio_tungstenite::{
    accept_hdr_async,
    tungstenite::{
        Message,
        handshake::server::{Request, Response as UpgradeResponse},
    },
};

use super::endpoint;
use crate::{RelayState, response::Response, virtual_socket::VirtualSocketPipe};

#[tokio::test]
async fn virtual_socket_preserves_subprotocol_frames_and_service_restart_close() {
    let service = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let relay = RelayState::new().unwrap();
    relay.set_endpoint(Some(endpoint(&service)));
    let server = tokio::spawn(async move {
        let (stream, _) = service.accept().await.unwrap();
        let mut socket = accept_hdr_async(
            stream,
            |request: &Request, mut response: UpgradeResponse| {
                assert_eq!(request.uri().path(), "/v1/stream");
                assert_eq!(request.headers()["authorization"], "Bearer fixture-session");
                assert_eq!(request.headers()["sec-websocket-protocol"], "ai.v1");
                response
                    .headers_mut()
                    .insert("sec-websocket-protocol", "ai.v1".parse().unwrap());
                Ok(response)
            },
        )
        .await
        .unwrap();
        assert_eq!(
            socket.next().await.unwrap().unwrap(),
            Message::Text(r#"{"type":"subscribe","epoch":0,"seq":0}"#.into())
        );
        socket.send(Message::Text("fixture".into())).await.unwrap();
        let Some(Ok(Message::Close(Some(close)))) = socket.next().await else {
            panic!("expected close");
        };
        assert_eq!(u16::from(close.code), 1012);
    });
    let wake = Arc::new(Notify::new());
    let callback = Arc::clone(&wake);
    let mut pipe =
        VirtualSocketPipe::new(Arc::clone(&relay), Arc::new(move || callback.notify_one()));
    assert!(
        pipe.handle(
            "socket.open",
            &json!({"socketId":"test","path":"/v1/stream"})
        )
        .is_none()
    );
    assert!(
        pipe.handle(
            "socket.send",
            &json!({"socketId":"test","data":r#"{"type":"subscribe","epoch":0,"seq":0}"#})
        )
        .is_none()
    );
    let read = async {
        let mut kinds = Vec::new();
        loop {
            wake.notified().await;
            for frame in pipe.drain() {
                kinds.push(frame["kind"].as_str().unwrap().to_owned());
                if frame["kind"] == "message" {
                    assert_eq!(frame["data"], "fixture");
                    relay.set_endpoint(None);
                }
                if frame["kind"] == "close" {
                    assert_eq!(frame["code"], 1012);
                    return kinds;
                }
            }
        }
    };
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(10), read)
            .await
            .unwrap(),
        ["open", "message", "close"]
    );
    server.await.unwrap();
}

#[test]
fn terminal_service_state_has_a_structured_close_and_http_error() {
    let relay = RelayState::new().unwrap();
    let mut socket = VirtualSocketPipe::new(Arc::clone(&relay), Arc::new(|| {}));
    let open = json!({ "socketId": "test", "path": "/v1/stream" });
    let starting = socket.handle("socket.open", &open).unwrap();
    assert_eq!(starting["code"], 1013);
    assert!(
        starting["reason"]
            .as_str()
            .unwrap()
            .starts_with("service_starting: ")
    );
    relay.set_unavailable(crate::ServiceUnavailable::StoppedTooOften);
    relay.set_endpoint(None);
    let stopped = socket.handle("socket.open", &open).unwrap();
    assert_eq!(stopped["code"], 1011);
    assert!(
        stopped["reason"]
            .as_str()
            .unwrap()
            .starts_with("service_stopped_too_often: ")
    );
    let response = Response::unavailable(relay.unavailable());
    assert_eq!(response.status, 503);
}

#[tokio::test]
async fn control_connection_announces_capabilities_and_replies_on_its_own_socket() {
    use crate::control_stream::{ControlAnnouncements, ControlEvent, ControlStreamClient};

    let service = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let relay = RelayState::new().unwrap();
    let owner = endpoint(&service);
    relay.set_endpoint(Some(owner));
    let (received_reply, replied) = tokio::sync::oneshot::channel();
    let server = tokio::spawn(async move {
        let (stream, _) = service.accept().await.unwrap();
        let mut socket = accept_hdr_async(stream, |_: &Request, mut response: UpgradeResponse| {
            response
                .headers_mut()
                .insert("sec-websocket-protocol", "ai.v1".parse().unwrap());
            Ok(response)
        })
        .await
        .unwrap();
        for (kind, field) in [
            ("subscribe", "taskActivity"),
            ("capability.declare", "modules"),
            ("computer.hello", "host"),
            ("system.proxy", "settings"),
        ] {
            let Some(Ok(Message::Text(text))) = socket.next().await else {
                panic!("expected {kind}");
            };
            let frame: serde_json::Value = serde_json::from_str(&text).unwrap();
            assert_eq!(frame["type"], kind);
            assert!(!frame[field].is_null());
        }
        socket
            .send(Message::Text(
                r#"{"type":"status","running":3,"attention":1}"#.into(),
            ))
            .await
            .unwrap();
        socket.send(Message::Text(r#"{"type":"shell.present","id":"request","request":{"kind":"mcpServer","serverId":"demo"}}"#.into())).await.unwrap();
        let Some(Ok(Message::Text(text))) = socket.next().await else {
            panic!("expected shell.presented");
        };
        let frame: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(frame["id"], "request");
        assert_eq!(frame["type"], "shell.presented");
        received_reply.send(()).unwrap();
        let Some(Ok(Message::Close(Some(close)))) = socket.next().await else {
            panic!("expected 1012 close");
        };
        assert_eq!(u16::from(close.code), 1012);
    });

    let (send, mut receive) = tokio::sync::mpsc::channel(16);
    let control = ControlStreamClient::start(
        &relay,
        ControlAnnouncements {
            modules: json!([{"module":"files","ops":["files.pick"]}]),
            computer_hello: Some(json!({"type":"computer.hello","host":{
                "hostId":"demo","instanceId":"demo-instance","protocol":1,
                "lockHeld":false,"profiles":[],"unsettled":[]
            }})),
            system_proxy: Some(json!({"type":"system.proxy","settings":{"mode":"direct"}})),
        },
        move |event| {
            send.try_send(event).unwrap();
        },
    );
    tokio::time::timeout(Duration::from_secs(10), async {
        let Some(ControlEvent::Connected(connected)) = receive.recv().await else {
            panic!("expected connect")
        };
        let Some(ControlEvent::Frame { frame: status, .. }) = receive.recv().await else {
            panic!("expected status")
        };
        assert_eq!(status["running"], 3);
        let Some(ControlEvent::Frame { frame, reply }) = receive.recv().await else {
            panic!("expected approval")
        };
        assert_eq!(reply.generation(), connected.generation());
        assert!(
            reply.send(json!({"type":"shell.presented","id":frame["id"],"result":{"shown":false}}))
        );
        replied.await.unwrap();
        relay.set_endpoint(None);
        let Some(ControlEvent::Disconnected { generation }) = receive.recv().await else {
            panic!("expected disconnect")
        };
        assert_eq!(generation, reply.generation());
        assert!(
            !reply.send(json!({"type":"shell.presented","id":"request","result":{"shown":false}}))
        );
        server.await.unwrap();
    })
    .await
    .unwrap();
    drop(control);
}

#[tokio::test]
async fn renderer_socket_accepts_an_integral_json_close_code() {
    let service = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let relay = RelayState::new().unwrap();
    relay.set_endpoint(Some(endpoint(&service)));
    let server = tokio::spawn(async move {
        let (stream, _) = service.accept().await.unwrap();
        let mut socket = accept_hdr_async(stream, |_: &Request, mut response: UpgradeResponse| {
            response
                .headers_mut()
                .insert("sec-websocket-protocol", "ai.v1".parse().unwrap());
            Ok(response)
        })
        .await
        .unwrap();
        let Some(Ok(Message::Close(Some(close)))) = socket.next().await else {
            panic!("expected a close frame");
        };
        assert_eq!(u16::from(close.code), 3001);
        assert_eq!(close.reason, "finished");
    });

    let wake = Arc::new(Notify::new());
    let callback = Arc::clone(&wake);
    let mut pipe = VirtualSocketPipe::new(relay, Arc::new(move || callback.notify_one()));
    pipe.handle(
        "socket.open",
        &json!({"socketId":"test","path":"/v1/stream"}),
    );
    tokio::time::timeout(Duration::from_secs(10), async {
        wake.notified().await;
        assert_eq!(pipe.drain()[0]["kind"], "open");
        pipe.handle(
            "socket.close",
            &json!({"socketId":"test","code":3001.0,"reason":"finished"}),
        );
        server.await.unwrap();
    })
    .await
    .unwrap();
}
