use std::time::{Duration, Instant};

use ai_win_core::bridge::{
    backlog::{FRAME_BACKLOG_GRACE, FRAME_BACKLOG_LIMIT, FrameBacklog},
    outbox::{Action, BridgeOutbox},
};
use serde_json::json;

use super::*;
use service_socket::MAX_MESSAGE_BYTES;

mod service_frames;

#[tokio::test]
async fn closed_outgoing_queue_waits_for_the_explicit_socket_close_reason() {
    use tokio::net::{TcpListener, TcpStream};
    use tokio_tungstenite::tungstenite::protocol::Role;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (client, peer) = tokio::join!(
        TcpStream::connect(listener.local_addr().unwrap()),
        listener.accept()
    );
    let _peer = peer.unwrap();
    let mut socket = ServiceSocket::from_raw_socket(client.unwrap(), Role::Client, None).await;
    let relay = RelayState::new().unwrap();
    let mut endpoints = relay.endpoints();
    let (outgoing, mut sends) = mpsc::channel(1);
    let (close, mut closing) = oneshot::channel();
    drop(outgoing);

    let work = exchange(
        &mut socket,
        &mut endpoints,
        &mut sends,
        &mut closing,
        &|_| true,
    );
    tokio::pin!(work);
    let mut context = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(work.as_mut().poll(&mut context).is_pending());
    close.send(Frame::close(3001, "finished")).unwrap();
    assert!(matches!(work.await, (Frame::Close(3001, reason), false) if reason == "finished"));
}

#[test]
fn inbox_bounds_empty_frames_and_preserves_control_with_a_full_payload() {
    let mut inbox = Inbox::default();
    let id = "🟢".repeat(64);
    assert!(inbox.push(&id, 1, Frame::Open));
    assert!(inbox.push(&id, 1, Frame::Text("x".repeat(MAX_MESSAGE_BYTES))));
    assert!(!inbox.push(&id, 1, Frame::Text("another".into())));
    assert!(inbox.push(&id, 1, Frame::close(1013, "fell behind")));
    assert!(!inbox.dropped_control);

    let mut inbox = Inbox::default();
    let empty_count = (0..)
        .take_while(|_| inbox.push(&id, 1, Frame::Text(String::new())))
        .count();
    assert_eq!(empty_count, 256 * 1024 / (48 + id.len()));
    assert!(!inbox.push(&id, 1, Frame::Close(1000, String::new())));
    assert!(inbox.dropped_control);
}

#[test]
fn payload_overflow_keeps_one_terminal_for_the_stream_already_removed() {
    let mut pipe = new_pipe();
    let (_already_closed, closing) = add_socket(&mut pipe, "peer-closed");
    let (_active, mut active_closing) = add_socket(&mut pipe, "active");
    let mut outbox = ready_outbox();
    let now = Instant::now();
    let mut backlog = FrameBacklog::default();
    let payload = Frame::Text("x".repeat(MAX_MESSAGE_BYTES));
    assert!(pipe.inbox.lock().unwrap().push("active", 1, payload));
    pipe.pump_outbox(&mut outbox, &mut backlog, now).unwrap();
    drop(take_only_frame(&mut outbox));

    let mut inbox = pipe.inbox.lock().unwrap();
    assert!(inbox.push("peer-closed", 1, Frame::close(1000, "")));
    assert!(inbox.push("active", 1, Frame::Text("x".into())));
    drop(inbox);
    pipe.pump_outbox(&mut outbox, &mut backlog, now).unwrap();
    assert!(pipe.sockets.is_empty());
    assert!(matches!(
        active_closing.try_recv(),
        Ok(Frame::Close(1013, _))
    ));
    assert!(closing.blocking_recv().is_err());
    assert!(outbox.next_message().is_none());
    assert_eq!(outbox.completed(0), Action::Flush);
    let delivered = outbox.next_message().unwrap();
    let frames = delivered["payload"]["frames"].as_array().unwrap();
    assert_eq!(frames.len(), 2);
    assert_eq!(frames[0]["socketId"], "peer-closed");
    assert_eq!(frames[0]["code"], 1000);
    assert_eq!(frames[1]["socketId"], "active");
    assert_eq!(frames[1]["code"], 1013);
    assert_eq!(outbox.completed(0), Action::None);
}

#[test]
fn a_metadata_full_batch_in_flight_leaves_room_to_close_all_sockets() {
    let mut outbox = ready_outbox();
    let mut pipe = new_pipe();
    let close_id = "just-closed";
    let (_closed, closed) = add_socket(&mut pipe, close_id);
    pipe.inbox
        .lock()
        .unwrap()
        .push(close_id, 1, Frame::close(1000, ""));
    let now = Instant::now();
    let mut backlog = FrameBacklog::default();
    pipe.pump_outbox(&mut outbox, &mut backlog, now).unwrap();
    assert!(closed.blocking_recv().is_err());

    let ids: Vec<_> = (0..MAX_RENDERER_SOCKETS)
        .map(|index| format!("{index:02}{}", "🟢".repeat(62)))
        .collect();
    let owners: Vec<_> = ids.iter().map(|id| add_socket(&mut pipe, id)).collect();

    while outbox
        .post_frame(Frame::Text(String::new()).json(close_id.into()))
        .is_ok()
    {}
    let full = outbox.outstanding_frame_bytes();
    assert!(full <= 256 * 1024);
    assert!(full > 256 * 1024 - (48 + close_id.len()));
    let old_batch = outbox.next_message().unwrap();
    let first = &old_batch["payload"]["frames"][0];
    assert_eq!(first["socketId"], close_id);
    assert_eq!(first["code"], 1000);
    assert_eq!(outbox.outstanding_frame_bytes(), full);

    assert!(pipe.inbox.lock().unwrap().push(&ids[0], 1, Frame::Open));
    pipe.pump_outbox(&mut outbox, &mut backlog, now).unwrap();
    assert!(pipe.sockets.is_empty());
    for (_, mut closing) in owners {
        assert!(matches!(closing.try_recv(), Ok(Frame::Close(1013, _))));
    }
    assert_eq!(outbox.completed(0), Action::Flush);
    let delivered = outbox.next_message().unwrap();
    let frames = delivered["payload"]["frames"].as_array().unwrap();
    assert_eq!(frames.len(), MAX_RENDERER_SOCKETS);
    for id in ids {
        assert_eq!(
            frames
                .iter()
                .filter(|frame| frame["socketId"] == id && frame["code"] == 1013)
                .count(),
            1
        );
    }
    assert_eq!(outbox.completed(0), Action::None);
}

#[test]
fn a_sustained_in_flight_backlog_closes_after_ten_seconds() {
    let mut pipe = new_pipe();
    let (_active, mut closing) = add_socket(&mut pipe, "active");
    let mut outbox = ready_outbox();
    assert!(pipe.inbox.lock().unwrap().push(
        "active",
        1,
        Frame::Text("x".repeat(FRAME_BACKLOG_LIMIT))
    ));
    let now = Instant::now();
    let mut backlog = FrameBacklog::default();
    pipe.pump_outbox(&mut outbox, &mut backlog, now).unwrap();
    drop(take_only_frame(&mut outbox));
    pipe.pump_outbox(
        &mut outbox,
        &mut backlog,
        now + FRAME_BACKLOG_GRACE - Duration::from_millis(1),
    )
    .unwrap();
    assert!(matches!(
        closing.try_recv(),
        Err(oneshot::error::TryRecvError::Empty)
    ));
    pipe.pump_outbox(&mut outbox, &mut backlog, now + FRAME_BACKLOG_GRACE)
        .unwrap();
    assert!(matches!(closing.try_recv(), Ok(Frame::Close(1013, _))));
    assert_eq!(outbox.completed(0), Action::Flush);
    assert_eq!(take_only_frame(&mut outbox)["code"], 1013);
    assert_eq!(outbox.completed(0), Action::None);
}

#[test]
fn a_synchronous_socket_failure_uses_the_terminal_reserve_when_needed() {
    let mut pipe = new_pipe();
    let mut outbox = ready_outbox();
    let id = "🟢".repeat(64);
    while outbox
        .post_frame(Frame::Text(String::new()).json(id.clone()))
        .is_ok()
    {}
    drop(outbox.next_message().unwrap());

    let reply = pipe
        .handle("socket.open", &json!({ "socketId": id }))
        .unwrap();
    assert_eq!(
        pipe.post_outbox_reply(&mut outbox, reply),
        Ok(Action::Flush)
    );
    assert_eq!(outbox.completed(0), Action::Flush);
    let terminal = take_only_frame(&mut outbox);
    assert_eq!(terminal["socketId"], id);
    assert_eq!(terminal["code"], 1013);
    assert_eq!(outbox.completed(0), Action::None);
}

fn new_pipe() -> VirtualSocketPipe {
    VirtualSocketPipe::new(RelayState::new().unwrap(), Arc::new(|| {}))
}

fn ready_outbox() -> BridgeOutbox {
    let mut outbox = BridgeOutbox::default();
    assert_eq!(outbox.page_did_become_ready(), Action::None);
    outbox
}

fn take_only_frame(outbox: &mut BridgeOutbox) -> Value {
    let mut message = outbox.next_message().unwrap();
    assert_eq!(message["event"], "socket.frames");
    let frames = message["payload"]["frames"].as_array_mut().unwrap();
    assert_eq!(frames.len(), 1);
    frames.pop().unwrap()
}

fn add_socket(
    pipe: &mut VirtualSocketPipe,
    id: &str,
) -> (mpsc::Receiver<String>, oneshot::Receiver<Frame>) {
    let (send, outgoing) = mpsc::channel(1);
    let (close, closing) = oneshot::channel();
    let old = pipe.sockets.insert(
        id.into(),
        Socket {
            generation: 1,
            send,
            close,
        },
    );
    assert!(old.is_none());
    (outgoing, closing)
}
