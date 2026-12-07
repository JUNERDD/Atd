use std::{
    sync::atomic::{AtomicUsize, Ordering},
    time::Duration,
    time::Instant,
};

use ai_win_core::bridge::{
    backlog::{FRAME_BACKLOG_GRACE, FrameBacklog},
    coding::RendererMessage,
    outbox::Action,
};
use serde_json::json;
use tokio::{net::TcpListener, sync::Notify};
use tokio_tungstenite::{
    accept_hdr_async,
    tungstenite::{
        handshake::server::{Request, Response},
        protocol::{CloseFrame, frame::coding::CloseCode},
    },
};

use super::*;
use service_socket::MAX_MESSAGE_BYTES;

#[tokio::test]
async fn first_ui_turn_delivers_a_complete_message_at_the_transport_limit() {
    for id in ["s".into(), "🟢".repeat(64)] {
        for peer_closes in [false, true] {
            exercise_full_frame(&id, peer_closes).await;
        }
    }
}

async fn exercise_full_frame(id: &str, peer_closes: bool) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = Endpoint::new(
        &format!("http://{}", listener.local_addr().unwrap()),
        "fixture-session",
        "fixture-service",
        1,
    )
    .unwrap();
    let relay = RelayState::new().unwrap();
    relay.set_endpoint(Some(endpoint));
    let reason = if id == "s" {
        String::new()
    } else {
        "🟢".repeat(30) + "é!"
    };
    let peer_reason = reason.clone();

    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut socket = accept_hdr_async(stream, |request: &Request, mut response: Response| {
            assert_eq!(request.uri().path(), "/v1/stream");
            assert_eq!(request.headers()["authorization"], "Bearer fixture-session");
            response
                .headers_mut()
                .insert("sec-websocket-protocol", "ai.v1".parse().unwrap());
            Ok(response)
        })
        .await
        .unwrap();
        socket
            .send(Message::Text("é".repeat(MAX_MESSAGE_BYTES / 2).into()))
            .await
            .unwrap();
        if peer_closes {
            let close = CloseFrame {
                code: CloseCode::Normal,
                reason: peer_reason.into(),
            };
            socket.close(Some(close)).await.unwrap();
        } else {
            let Some(Ok(Message::Close(Some(close)))) = socket.next().await else {
                panic!("expected the fixture's explicit close");
            };
            assert_eq!(u16::from(close.code), 1001);
        }
    });

    let queued = Arc::new(AtomicUsize::new(0));
    let wake = Arc::new(Notify::new());
    let callback = {
        let queued = Arc::clone(&queued);
        let wake = Arc::clone(&wake);
        move || {
            queued.fetch_add(1, Ordering::Relaxed);
            wake.notify_one();
        }
    };
    let mut pipe = VirtualSocketPipe::new(relay, Arc::new(callback));
    let open = json!({
        "type": "post", "method": "socket.open", "params": { "socketId": id, "path": "/v1/stream" }
    });
    let RendererMessage::Post { method, params } =
        RendererMessage::decode(&open.to_string()).unwrap()
    else {
        panic!("expected socket.open post");
    };
    assert!(pipe.handle(&method, &params).is_none());
    let expected = if peer_closes { 3 } else { 2 };
    tokio::time::timeout(Duration::from_secs(10), async {
        while queued.load(Ordering::Relaxed) < expected {
            wake.notified().await;
        }
    })
    .await
    .unwrap();

    let mut outbox = ready_outbox();
    let mut backlog = FrameBacklog::default();
    let now = Instant::now();
    pipe.pump_outbox(&mut outbox, &mut backlog, now).unwrap();
    assert_eq!(backlog.deadline(), Some(now + FRAME_BACKLOG_GRACE));
    let frame_overhead = 48 + id.len();
    let close_bytes = if peer_closes { reason.len() } else { 0 };
    assert_eq!(
        outbox.outstanding_frame_bytes(),
        MAX_MESSAGE_BYTES + expected * frame_overhead + close_bytes
    );
    assert_eq!(take_only_frame(&mut outbox)["kind"], "open");
    assert_eq!(outbox.completed(0), Action::Flush);
    let message = take_only_frame(&mut outbox);
    let text = message["data"].as_str().unwrap();
    assert_eq!(message["socketId"], id);
    assert_eq!(message["kind"], "message");
    assert_eq!(text.len(), MAX_MESSAGE_BYTES);
    assert!(text.starts_with('é') && text.ends_with('é'));
    assert_eq!(
        outbox.outstanding_frame_bytes(),
        MAX_MESSAGE_BYTES + (expected - 1) * frame_overhead + close_bytes,
    );
    drop(message);
    if peer_closes {
        assert_eq!(outbox.completed(0), Action::Flush);
        let close = take_only_frame(&mut outbox);
        assert_eq!(close["kind"], "close");
        assert_eq!(close["code"], 1000);
        assert_eq!(close["reason"], reason);
        assert!(pipe.sockets.is_empty());
    } else {
        assert!(pipe.sockets.contains_key(id));
        pipe.close_all(1001, "Fixture finished.");
    }
    assert_eq!(outbox.completed(0), Action::None);
    assert_eq!(outbox.outstanding_frame_bytes(), 0);

    tokio::time::timeout(Duration::from_secs(10), server)
        .await
        .unwrap()
        .unwrap();
}
