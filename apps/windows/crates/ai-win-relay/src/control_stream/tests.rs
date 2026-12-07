use super::*;
use crate::control_frames::is_control_frame;

fn check(frame: &Value) -> bool {
    is_control_frame(&frame.to_string(), frame)
}

#[test]
fn filters_frames_that_do_not_belong_to_the_control_subscriber() {
    assert!(check(&json!({"type":"status","running":0,"attention":8})));
    assert!(!check(&json!({"type":"status","running":-1,"attention":8})));
    assert!(check(&json!({"type":"invalidate","scope":"widgets"})));
    assert!(!check(&json!({"type":"invalidate","scope":"tasks"})));
    assert!(!check(&json!({"type":"event","event":{}})));
}

#[test]
fn replies_stop_when_their_connection_ends() {
    let (reply, mut receiver) = ControlReply::new(7);
    assert!(!reply.send(json!({"type":"subscribe"})));
    assert!(reply.send(json!({"type":"shell.presented"})));
    assert!(receiver.try_recv().is_ok());
    reply.disconnect();
    assert!(!reply.send(json!({"type":"shell.presented"})));
}

use crate::control_inbox::{ComputerEvent, ComputerInbox, ComputerRequest, ComputerStop};
use ai_win_core::capabilities::arbiter::{DeviceArbiter, DeviceResource};

fn request_json(id: &str, run: &str, operation: &str) -> Value {
    json!({"type":"computer.request","request":{
        "requestId":id, "hostId":"host", "hostGeneration":2, "serviceEpoch":"epoch",
        "envelope":{
            "runId":run, "operationId":operation, "taskId":"task", "executionId":"execution",
            "toolCallId":"tool", "foregroundAllowed":false, "unattended":false,
            "deadlineAt":"2126-01-01T00:00:00.000Z"
        },
        "op":{"kind":"status","actionIds":[]}
    }})
}

fn request(reply: &ControlReply, id: &str, run: &str, op: &str) -> ControlEvent {
    ControlEvent::ComputerRequest {
        request: ComputerRequestFrame::decode(&request_json(id, run, op).to_string()).unwrap(),
        reply: reply.clone(),
    }
}

fn cancel(
    reply: &ControlReply,
    run: &str,
    operation: Option<&str>,
    reason: ComputerCancelReason,
) -> ControlEvent {
    ControlEvent::ComputerCancel {
        cancel: ComputerCancel {
            run_id: run.to_owned(),
            operation_id: operation.map(str::to_owned),
            reason,
        },
        reply: reply.clone(),
    }
}

fn open(inbox: &ComputerInbox, reply: &ControlReply) {
    assert!(!inbox.observe(&ControlEvent::Connected(reply.clone()), true));
    assert!(
        matches!(inbox.drain().as_slice(), [ComputerEvent::Connected { generation }] if *generation == reply.generation())
    );
}

fn admit(
    inbox: &ComputerInbox,
    reply: &ControlReply,
    id: &str,
    run: &str,
    operation: &str,
) -> ComputerRequest {
    assert!(inbox.observe(&request(reply, id, run, operation), true));
    let Some(ComputerEvent::Request(work)) = inbox.drain().pop() else {
        panic!("expected worker request")
    };
    work
}

fn next_reply(frames: &mut mpsc::Receiver<Outgoing>) -> Value {
    let Message::Text(text) = frames.try_recv().unwrap().frame.message else {
        panic!("expected text")
    };
    serde_json::from_str(&text).unwrap()
}

#[test]
fn validates_transport_identity_and_keeps_business_fields_for_provider() {
    let raw = request_json("id", "run", "op")
        .to_string()
        .replace("\"hostGeneration\":2", "\"hostGeneration\":2.0");
    let value = ComputerRequestFrame::decode(&raw).unwrap();
    assert!(value.raw_request().contains("\"hostGeneration\":2.0"));
    assert_eq!(
        value.reply(Ok(json!({"kind":"status","records":[]})))["reply"]["hostGeneration"],
        2.0
    );
    let duplicate = raw.replace("\"runId\":\"run\"", "\"runId\":\"run\",\"runId\":\"other\"");
    assert!(ComputerRequestFrame::decode(&duplicate).is_none());
    let null = r#"{"type":"computer.cancel","runId":"run","operationId":null,"reason":"finished"}"#;
    assert!(ComputerCancel::decode(null).is_none());
    let duplicate =
        r#"{"type":"computer.cancel","runId":"run","reason":"finished","reason":"revoked"}"#;
    assert!(ComputerCancel::decode(duplicate).is_none());
    for (name, reason) in [
        ("stopped", ComputerCancelReason::Stopped),
        ("finished", ComputerCancelReason::Finished),
        ("timedOut", ComputerCancelReason::TimedOut),
        ("revoked", ComputerCancelReason::Revoked),
        ("shuttingDown", ComputerCancelReason::ShuttingDown),
    ] {
        let frame = json!({"type":"computer.cancel","runId":"run","reason":name});
        assert_eq!(
            ComputerCancel::decode(&frame.to_string()).unwrap().reason,
            reason
        );
    }
}

#[test]
fn missing_provider_refuses_before_any_dispatch() {
    let (reply, mut frames) = ControlReply::new(7);
    let inbox = ComputerInbox::default();
    assert!(inbox.observe(&request(&reply, "id", "run", "op"), false));
    assert!(inbox.drain().is_empty());
    assert_eq!(
        next_reply(&mut frames),
        json!({"type":"computer.reply","reply":{
            "requestId":"id", "hostId":"host", "hostGeneration":2, "serviceEpoch":"epoch",
            "ok":false, "error":{"code":"hostUnavailable", "message":"The shell has no available computer host."}
        }})
    );
}

#[test]
fn request_saturation_preserves_targeted_cancel_and_waiter_releases_device() {
    let inbox = ComputerInbox::default();
    let (reply, mut frames) = ControlReply::new(7);
    open(&inbox, &reply);
    let running = admit(&inbox, &reply, "running", "run", "op");
    let unrelated = admit(&inbox, &reply, "other", "other-run", "op");
    let devices = DeviceArbiter::default();
    let lease = devices.claim(&[DeviceResource::ForegroundInput]).unwrap();
    let worker = std::thread::spawn(move || {
        let expected = ComputerStop::Service(ComputerCancelReason::Revoked);
        assert_eq!(
            running.cancellation().wait_timeout(Duration::from_secs(5)),
            Some(expected)
        );
        drop(lease);
        assert!(running.complete(Err(json!({"code":"cancelled","message":"revoked"}))));
    });
    assert!(devices.claim(&[DeviceResource::ForegroundInput]).is_err());
    for i in 0..32 {
        assert!(inbox.observe(
            &request(&reply, &format!("queued-{i}"), "run", &format!("op-{i}")),
            true
        ));
    }
    assert_eq!(next_reply(&mut frames)["reply"]["error"]["code"], "busy");
    assert!(inbox.observe(
        &cancel(&reply, "run", Some("op"), ComputerCancelReason::Revoked),
        true
    ));
    worker.join().unwrap();
    assert!(devices.claim(&[DeviceResource::ForegroundInput]).is_ok());
    assert_eq!(unrelated.cancellation().reason(), None);
    let events = inbox.drain();
    assert!(
        matches!(events.last(), Some(ComputerEvent::Cancelled { generation: 7, cancel }) if cancel.run_id == "run" && cancel.operation_id.as_deref() == Some("op"))
    );
    let mut requests = 0;
    for event in events {
        if let ComputerEvent::Request(work) = event {
            requests += 1;
            assert!(work.complete(Ok(json!({"kind":"status","records":[]}))));
        }
    }
    assert_eq!(requests, 14);
    assert!(unrelated.complete(Ok(json!({"kind":"status","records":[]}))));
}

#[test]
fn queued_cancel_never_reaches_worker_and_idle_run_receives_cleanup() {
    let inbox = ComputerInbox::default();
    let (reply, mut frames) = ControlReply::new(7);
    open(&inbox, &reply);
    assert!(inbox.observe(&request(&reply, "queued", "run", "op"), true));
    for run in ["run", "idle-run"] {
        assert!(inbox.observe(
            &cancel(&reply, run, None, ComputerCancelReason::Finished),
            true
        ));
    }
    let events = inbox.drain();
    assert!(
        matches!(events.as_slice(), [ComputerEvent::Cancelled { cancel: first, .. }, ComputerEvent::Cancelled { cancel: second, .. }] if first.run_id == "run" && second.run_id == "idle-run")
    );
    let rejected = next_reply(&mut frames);
    assert_eq!(rejected["reply"]["requestId"], "queued");
    assert_eq!(rejected["reply"]["error"]["code"], "cancelled");
}

#[test]
fn cancellation_notice_overflow_disconnects_and_reconnect_isolated_even_with_reused_ids() {
    let inbox = ComputerInbox::default();
    let (first, _old_frames) = ControlReply::new(7);
    open(&inbox, &first);
    let old = admit(&inbox, &first, "reused", "run", "op");
    for i in 0..65 {
        inbox.observe(
            &cancel(
                &first,
                &format!("not-active-{i}"),
                None,
                ComputerCancelReason::Finished,
            ),
            true,
        );
    }
    assert_eq!(
        old.cancellation().reason(),
        Some(ComputerStop::Disconnected)
    );
    assert!(!first.is_connected());

    let (next, mut new_frames) = ControlReply::new(8);
    inbox.observe(&ControlEvent::Connected(next.clone()), true);
    assert!(matches!(
        inbox.drain().as_slice(),
        [
            ComputerEvent::Disconnected { generation: 7 },
            ComputerEvent::Connected { generation: 8 }
        ]
    ));
    let current = admit(&inbox, &next, "reused", "run", "op");
    inbox.observe(
        &cancel(&first, "run", Some("op"), ComputerCancelReason::Stopped),
        true,
    );
    inbox.observe(&ControlEvent::Disconnected { generation: 7 }, true);
    assert_eq!(current.cancellation().reason(), None);
    assert!(!old.complete(Ok(json!({"kind":"status","records":[]}))));
    assert!(new_frames.try_recv().is_err());
    assert!(current.complete(Ok(json!({"kind":"status","records":[]}))));
    assert_eq!(next_reply(&mut new_frames)["reply"]["requestId"], "reused");
}

#[test]
fn terminal_send_overflow_and_abandoned_requests_close_the_generation() {
    let inbox = ComputerInbox::default();
    let (reply, _frames) = ControlReply::new(7);
    let receive = |event| {
        inbox.observe(&event, true);
    };
    let generation = ActiveConnection {
        reply: &reply,
        receive: &receive,
    };
    open(&inbox, &reply);
    let failed = admit(&inbox, &reply, "failed", "run", "op");
    let other = admit(&inbox, &reply, "active", "run", "op-2");
    for _ in 0..64 {
        assert!(reply.send(json!({"type":"computer.progress","progress":{}})));
    }
    assert!(!other.progress(json!({})));
    assert!(reply.is_connected());
    assert!(!failed.complete(Ok(json!({"kind":"status","records":[]}))));
    assert!(!reply.is_connected());
    drop(generation);
    assert_eq!(
        other.cancellation().reason(),
        Some(ComputerStop::Disconnected)
    );

    let (next, _frames) = ControlReply::new(8);
    open_after_disconnect(&inbox, &next);
    drop(admit(&inbox, &next, "abandoned", "run", "op"));
    assert!(!next.is_connected());
    assert!(matches!(
        inbox.drain().as_slice(),
        [ComputerEvent::Disconnected { generation: 8 }]
    ));
}

fn open_after_disconnect(inbox: &ComputerInbox, reply: &ControlReply) {
    assert!(matches!(
        inbox.drain().as_slice(),
        [ComputerEvent::Disconnected { .. }]
    ));
    open(inbox, reply);
}

#[test]
fn shutdown_signals_workers_before_provider_cleanup_and_refuses_new_connection() {
    let inbox = ComputerInbox::default();
    let (reply, _old_frames) = ControlReply::new(7);
    open(&inbox, &reply);
    let work = admit(&inbox, &reply, "id", "run", "op");
    inbox.close();
    assert_eq!(work.cancellation().wait(), ComputerStop::ShellShutdown);
    assert!(matches!(
        inbox.drain().as_slice(),
        [ComputerEvent::Disconnected { generation: 7 }]
    ));
    let (later, _new_frames) = ControlReply::new(8);
    inbox.observe(&ControlEvent::Connected(later.clone()), true);
    assert!(!later.is_connected());
    assert!(inbox.drain().is_empty());
}

#[test]
fn duplicate_in_flight_request_cannot_reply_for_the_original() {
    let inbox = ComputerInbox::default();
    let (reply, mut frames) = ControlReply::new(7);
    open(&inbox, &reply);
    let first = admit(&inbox, &reply, "same-id", "run", "operation");
    assert!(inbox.observe(&request(&reply, "same-id", "other-run", "other-op"), true));
    assert!(!reply.is_connected());
    assert_eq!(
        first.cancellation().reason(),
        Some(ComputerStop::Disconnected)
    );
    assert!(!first.complete(Ok(json!({"kind":"status","records":[]}))));
    assert!(frames.try_recv().is_err());
    assert!(matches!(
        inbox.drain().as_slice(),
        [ComputerEvent::Disconnected { generation: 7 }]
    ));
}

mod observation;
mod socket;
