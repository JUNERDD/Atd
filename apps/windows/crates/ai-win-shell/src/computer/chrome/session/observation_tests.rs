use super::super::super::cdp_relay;
use super::super::{Link, preview::fixture};
use super::*;
use ai_win_chrome_host::k2::{ConnId, K2InboundFrame, K2OutboundFrame};
use ai_win_core::capabilities::arbiter::DeviceResource;
use ai_win_driver_kit::computer::{
    admission::{Envelope, admit},
    read_capture::SharedCapture,
};
use std::{
    cell::Cell,
    io,
    sync::mpsc::{self, Receiver},
    time::{Duration, Instant},
};
use time::OffsetDateTime;
use tokio::sync::oneshot;

// An ordinary single-color 1x1 JPEG. No browser session or user document supplies fixture pixels.
const JPEG: &str = concat!(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcp",
    "LDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIy",
    "MjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAA",
    "AAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJgBILv/2Q==",
);
const DOCUMENT: &str = "12345678-1234-1234-1234-123456789012";
const OTHER_DOCUMENT: &str = "92345678-1234-1234-1234-123456789012";

enum Outcome {
    Image(&'static str),
    Pending,
}

struct Synthetic {
    channel: Arc<Channel>,
    frames: Receiver<K2OutboundFrame>,
    outcome: Outcome,
    prepared: Cell<u32>,
}

impl Synthetic {
    fn complete(&self, frame: K2InboundFrame) {
        self.channel.capture_frame(
            &Link {
                id: "channel".into(),
                install: "install".into(),
            },
            frame,
        );
    }
}

impl CdpIo for Synthetic {
    type Worker = ();

    fn unlocked(&self) -> bool {
        true
    }

    fn prepare(&self) -> Result<Self::Worker, Value> {
        self.prepared.set(self.prepared.get() + 1);
        Ok(())
    }

    fn exchange(
        &self,
        _: Self::Worker,
        conn: &str,
        _command: cdp_relay::Command<'_>,
        receiver: oneshot::Receiver<Value>,
        dispatch: impl FnOnce(Value) -> io::Result<()>,
        stopped: &dyn Fn() -> bool,
    ) -> Result<Value, Value> {
        assert!(!stopped());
        dispatch(json!({"id":1,"method":"Page.captureScreenshot","params":{}}))
            .map_err(|error| super::error("transport", &error.to_string()))?;
        if let Outcome::Image(document) = self.outcome {
            let command = json!({"id":1,"result":{"data":JPEG,"document":document}});
            self.complete(K2InboundFrame::Cdp {
                conn: ConnId::new(conn).unwrap(),
                msg: command.to_string(),
            });
            return receiver
                .blocking_recv()
                .map_err(|error| super::error("transport", &error.to_string()));
        }
        Err(super::error(
            "timeout",
            "The fixture has no terminal receipt yet.",
        ))
    }
}

struct Selected {
    transport: Synthetic,
    envelope: Envelope,
    op: Value,
    dir: tempfile::TempDir,
}

impl Selected {
    fn new(outcome: Outcome) -> Self {
        let (channel, _, reference, dir) = fixture();
        let (tx, frames) = mpsc::sync_channel(8);
        channel
            .inner
            .lock()
            .unwrap()
            .profiles
            .get_mut("install")
            .unwrap()
            .tx = tx;
        let at = OffsetDateTime::now_utc() + Duration::from_secs(5);
        let envelope = Envelope {
            task_id: "task".into(),
            run_id: "run".into(),
            execution_id: "root:run".into(),
            tool_call_id: "service:screen-context".into(),
            operation_id: "capture-operation".into(),
            deadline_at: at
                .format(&time::format_description::well_known::Rfc3339)
                .unwrap(),
            unattended: false,
            foreground_allowed: false,
            grant_ref: None,
        };
        let op = json!({"kind":"observe","targetRef":reference,
            "include":{"screenshot":true,"text":false,"tree":false}});
        Self {
            transport: Synthetic {
                channel,
                frames,
                outcome,
                prepared: Cell::new(0),
            },
            envelope,
            op,
            dir,
        }
    }

    fn owner(&self, task: &str, run: &str) -> SharedCapture {
        let lease = self
            .transport
            .channel
            .devices
            .claim(&[DeviceResource::ScreenCapture])
            .unwrap();
        SharedCapture::new(
            lease,
            task.into(),
            run.into(),
            Instant::now() + Duration::from_secs(10),
        )
    }

    fn read(&self, scope: &ReadScope) -> Result<(Value, Current), Value> {
        self.transport.channel.context_observation_with(
            &self.op,
            &self.envelope,
            &|| false,
            scope,
            &self.transport,
        )
    }
}

#[test]
fn matching_context_reads_a_new_jpeg_without_minting_an_action_observation() {
    let fixture = Selected::new(Outcome::Image(DOCUMENT));
    let owner = fixture.owner("task", "run");
    let scope = owner.scope(Arc::new(|| true));
    let (reply, current) = fixture.read(&scope).unwrap();
    assert_eq!(reply["kind"], "observation");
    assert_eq!(reply["observation"]["capture"]["width"], 1);
    assert_eq!(reply["observation"]["screenshot"]["base64"], JPEG);
    let open = fixture.transport.frames.try_recv().unwrap().to_value();
    assert_eq!(open["t"], "cdp.open");
    let capture = &reply["observation"]["ref"]["id"];
    assert_eq!(capture, &open["conn"]);
    assert_ne!(capture, "first");
    assert!(current());
    let state = fixture.transport.channel.inner.lock().unwrap();
    let run = &state.runs.active["run"];
    assert_eq!(run.observations.len(), 1);
    assert_eq!(run.observations.back().unwrap().preview().0, "first");
    drop(state);
    drop(scope.claim("task", "run").unwrap());
    drop(owner);
    assert!(!current());
}

#[test]
fn context_refuses_wrong_owner_and_broad_or_unattended_requests_without_queueing() {
    let mut fixture = Selected::new(Outcome::Image(DOCUMENT));
    let owner = fixture.owner("other-task", "run");
    let scope = owner.scope(Arc::new(|| true));
    assert!(fixture.read(&scope).is_err());
    assert!(fixture.transport.frames.try_recv().is_err());
    assert!(!owner.reading());
    drop(owner);

    let owner = fixture.owner("task", "run");
    let scope = owner.scope(Arc::new(|| true));
    fixture.op["include"]["tree"] = json!(true);
    assert_eq!(fixture.read(&scope).err().unwrap()["code"], "unsupported");
    fixture.op["include"]["tree"] = json!(false);
    let mut unattended = fixture.envelope.clone();
    unattended.unattended = true;
    let raw = json!({
        "requestId":"req-1","hostId":"host-1","hostGeneration":1,"serviceEpoch":"epoch-1",
        "envelope":unattended,
        "op":{"kind":"screenContext","targetRefIds":["target"],"includeShared":false,"limit":1}
    });
    assert_eq!(
        admit(&raw.to_string(), "host-1", 1).unwrap_err()["code"],
        "notQualified"
    );
    fixture.envelope.tool_call_id = "ordinary-action".into();
    assert_eq!(fixture.read(&scope).err().unwrap()["code"], "notQualified");
    assert!(fixture.transport.frames.try_recv().is_err());
    assert!(!owner.reading());
}

#[test]
fn context_denies_a_changed_document_and_retains_the_original_observation() {
    let fixture = Selected::new(Outcome::Image(OTHER_DOCUMENT));
    let owner = fixture.owner("task", "run");
    let scope = owner.scope(Arc::new(|| true));
    assert_eq!(
        fixture.read(&scope).err().unwrap()["code"],
        "targetUnavailable"
    );
    let state = fixture.transport.channel.inner.lock().unwrap();
    let run = &state.runs.active["run"];
    assert_eq!(run.observations.back().unwrap().preview().1, DOCUMENT);
    assert!(!owner.reading());
}

#[test]
fn timed_out_context_keeps_the_shared_device_until_its_exact_terminal_receipt() {
    let fixture = Selected::new(Outcome::Pending);
    let owner = fixture.owner("task", "run");
    let scope = owner.scope(Arc::new(|| true));
    assert_eq!(fixture.read(&scope).err().unwrap()["code"], "timeout");
    assert!(owner.reading());
    assert!(scope.claim("task", "run").is_err());
    assert_eq!(fixture.read(&scope).err().unwrap()["code"], "busy");
    assert_eq!(fixture.transport.prepared.get(), 1);
    let open = fixture.transport.frames.try_recv().unwrap().to_value();
    assert_eq!(open["t"], "cdp.open");
    for expected in ["cdp", "cdp.close"] {
        assert_eq!(
            fixture.transport.frames.try_recv().unwrap().frame_type(),
            expected
        );
    }
    let conn = ConnId::new(open["conn"].as_str().unwrap()).unwrap();
    fixture.transport.complete(K2InboundFrame::CdpSettled {
        conn: conn.clone(),
        proof: "0".repeat(64),
    });
    assert!(owner.reading());
    drop(owner);
    assert!(!scope.current());
    assert!(
        fixture
            .transport
            .channel
            .devices
            .claim(&[DeviceResource::ScreenCapture])
            .is_err()
    );
    fixture.transport.complete(K2InboundFrame::CdpSettled {
        conn,
        proof: open["selection"]["proof"].as_str().unwrap().into(),
    });
    assert!(
        fixture
            .transport
            .channel
            .devices
            .claim(&[DeviceResource::ScreenCapture])
            .is_ok()
    );
}

#[test]
fn recovery_waiting_for_the_exclusive_device_cannot_borrow_from_the_share() {
    let fixture = Selected::new(Outcome::Image(DOCUMENT));
    let owner = fixture.owner("task", "run");
    let scope = owner.scope(Arc::new(|| true));
    let pending = fixture
        .dir
        .path()
        .join("synthetic-app/ChromeCapture/pending.json");
    std::fs::create_dir_all(pending.parent().unwrap()).unwrap();
    std::fs::write(&pending, b"fixture unavailable record").unwrap();
    assert!(fixture.transport.channel.reload_capture_recovery().is_err());
    assert_eq!(fixture.read(&scope).err().unwrap()["code"], "busy");
    assert_eq!(fixture.transport.prepared.get(), 0);
    assert!(fixture.transport.frames.try_recv().is_err());
    assert!(!owner.reading());
}

#[test]
fn an_ordinary_observe_does_not_borrow_the_shared_device() {
    let fixture = Selected::new(Outcome::Image(DOCUMENT));
    let owner = fixture.owner("task", "run");
    let result = fixture.transport.channel.observe_read(
        &fixture.op,
        &fixture.envelope,
        &|| false,
        None,
        &fixture.transport,
    );
    assert_eq!(result.unwrap_err()["code"], "busy");
    assert!(fixture.transport.frames.try_recv().is_err());
    assert!(!owner.reading());
}
