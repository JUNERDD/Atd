// Windows native runner (unlocked, visible interactive desktop with WGC):
// cargo test -p ai-win-shell sharing::tests
// cargo test -p ai-win-shell sharing::tests -- --ignored --nocapture --test-threads=1
// Follow the console prompts and select only the named windows on the picker Windows tab.
// On systems that show a system capture border, verify it stays visible around each selected sample.
mod budget;
mod controls;
mod epoch;
mod fixture;

use super::*;
use fixture::Fixture;
use std::thread;

fn envelope() -> Envelope {
    Envelope {
        task_id: "fixture-task".into(),
        run_id: "fixture-run".into(),
        execution_id: "root:fixture-run".into(),
        tool_call_id: "fixture-call".into(),
        operation_id: "fixture-op".into(),
        unattended: false,
        foreground_allowed: false,
        deadline_at: "2099-01-01T00:00:00Z".into(),
        grant_ref: None,
    }
}

fn start() -> Value {
    json!({"kind":"screenShare","mode":"start"})
}

#[test]
fn unauthorized_start_never_requests_capture() {
    use ai_win_driver_kit::computer::admission::admit;

    let (sender, receiver) = mpsc::sync_channel(1);
    let devices = DeviceArbiter::default();
    let mut sharing = Sharing::new(
        devices.clone(),
        sender,
        Arc::new(|| panic!("picker requested")),
    );
    let base = envelope();
    let mut unattended = base.clone();
    unattended.unattended = true;
    let mut branch = base.clone();
    branch.execution_id = "branch:fixture-run".into();
    let mut granted = base.clone();
    granted.grant_ref = Some(json!("fixture"));
    for (operation, environment, expected_code) in [
        (
            json!({"kind":"screenShare","mode":"start","path":"arbitrary"}),
            base.clone(),
            "unsupported",
        ),
        (start(), unattended, "notQualified"),
        (start(), branch, "needsConsent"),
        (start(), granted, "notQualified"),
    ] {
        let frame = json!({
            "requestId": "req-1",
            "hostId": "host-1",
            "hostGeneration": 1,
            "serviceEpoch": "epoch-1",
            "envelope": environment,
            "op": operation,
        })
        .to_string();
        assert_eq!(
            admit(&frame, "host-1", 1).unwrap_err()["code"],
            expected_code
        );
    }
    assert!(receiver.try_recv().is_err());
    assert!(devices.held().is_empty());
    assert!(sharing.monitor().is_empty());
    assert_eq!(
        sharing
            .handle(
                &json!({"kind":"screenShare","mode":"read","timeoutMs":0}),
                &base,
                &|| false
            )
            .unwrap()["reason"],
        "notStarted"
    );
}

#[test]
#[ignore = "requires Windows Graphics Capture consent and four self-owned window selections"]
fn four_selected_sources_hold_one_lease_until_the_final_window_closes() {
    let mut fixture = Fixture::new();
    let env = envelope();
    fixture.dismiss_selection();
    assert_cancelled_selection(&mut fixture, &env);
    fixture.assert_empty();
    fixture.cancel_selection();
    assert_cancelled_selection(&mut fixture, &env);
    fixture.assert_empty();

    let mut ids = Vec::new();
    let mut cursor = Vec::new();
    for index in 0..4 {
        fixture.expect_selection(index);
        let ack = fixture
            .sharing
            .handle(&start(), &env, &fixture.stop())
            .unwrap();
        cursor = assert_selection_ack(&ack, index + 1);
        let previews = fixture.sharing.previews();
        assert_eq!(previews.len(), index + 1);
        let preview = previews
            .iter()
            .find(|p| p["label"] == fixture.names[index])
            .unwrap();
        ids.push(preview["sourceId"].clone());
        assert_eq!(fixture.devices.held(), [DeviceResource::ScreenCapture]);
        assert!(fixture.devices.claim(&[DeviceResource::Dialog]).is_err());
    }
    assert_eq!(
        fixture
            .sharing
            .handle(&start(), &env, &|| false)
            .unwrap_err()["code"],
        "busy"
    );

    let deadline = Instant::now() + Duration::from_secs(15);
    let (mut queued, delivery) = loop {
        let reply = fixture
            .sharing
            .handle(
                &json!({"kind":"screenShare","mode":"read","timeoutMs":0,"after":cursor}),
                &env,
                &|| false,
            )
            .unwrap();
        assert_eq!(reply["state"], "sharing");
        let frames = reply["sources"].as_array().unwrap();
        assert_eq!(frames.len(), 4);
        if frames.iter().all(|f| f["state"] == "frame")
            && let Some(delivery) = fixture.sharing.frame_guard(frames)
            && delivery()
        {
            frames.iter().for_each(assert_jpeg);
            break (frames.clone(), delivery);
        }
        assert!(
            Instant::now() < deadline,
            "selected windows did not produce four frames"
        );
        thread::sleep(Duration::from_millis(50));
    };

    budget::check(&mut fixture, &env, &ids);

    let mut other = env.clone();
    other.task_id = "other-task".into();
    let foreign = fixture.sharing.context(
        &json!({"kind":"screenContext","targetRefIds":[],"includeShared":true,"limit":4}),
        &other,
    );
    assert_eq!(foreign["sources"], json!([]));
    assert_eq!(foreign["sharedSources"], json!([]));
    assert_eq!(
        fixture
            .sharing
            .handle(
                &json!({"kind":"screenShare","mode":"stop"}),
                &other,
                &|| false
            )
            .unwrap(),
        ended("stopped")
    );
    assert_eq!(fixture.sharing.previews().len(), 4);
    for (index, id) in ids[..3].iter().enumerate() {
        let ack = fixture
            .sharing
            .handle(
                &json!({"kind":"screenShare","mode":"stop","sourceId":id}),
                &env,
                &|| false,
            )
            .unwrap();
        assert_selection_ack(&ack, 3 - index);
        assert!(!delivery());
        fixture.sharing.validate_delivery(&mut queued);
        let revoked = queued
            .iter()
            .find(|frame| frame["sourceId"] == *id)
            .unwrap();
        assert_eq!(revoked["state"], "unavailable");
        assert!(revoked.get("base64").is_none());
        assert!(
            fixture
                .sharing
                .monitor()
                .iter()
                .all(|f| f["sourceId"] != *id)
        );
        assert_eq!(fixture.devices.held(), [DeviceResource::ScreenCapture]);
    }

    fixture.cancel_selection();
    assert_cancelled_selection(&mut fixture, &env);
    assert_eq!(fixture.sharing.previews().len(), 1);
    assert_eq!(fixture.devices.held(), [DeviceResource::ScreenCapture]);
    let deadline = Instant::now() + Duration::from_secs(10);
    let (mut final_frame, final_guard) = loop {
        let frames = fixture.sharing.monitor();
        if let Some(guard) = fixture.sharing.frame_guard(&frames)
            && guard()
        {
            break (frames, guard);
        }
        assert!(
            Instant::now() < deadline,
            "remaining HWND produced no frame"
        );
        thread::sleep(Duration::from_millis(25));
    };
    let id = ids[3].as_str().unwrap();
    let source = fixture.sharing.sources[id].lifetime();
    fixture.close.send(3).unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while !source.closed() {
        assert!(
            Instant::now() < deadline,
            "the selected HWND did not raise Closed"
        );
        thread::sleep(Duration::from_millis(25));
    }
    assert!(!final_guard());
    fixture.sharing.validate_delivery(&mut final_frame);
    assert_eq!(final_frame[0]["state"], "unavailable");
    assert!(final_frame[0].get("base64").is_none());
    fixture.assert_empty();
}

#[test]
#[ignore = "requires selecting a self-owned window, then manually locking the Windows runner"]
fn lock_revokes_frames_and_releases_capture() {
    let mut fixture = Fixture::new();
    fixture.expect_selection(0);
    fixture
        .sharing
        .handle(&start(), &envelope(), &fixture.stop())
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let frames = fixture.sharing.monitor();
        if let Some(frame) = frames.iter().find(|f| f["state"] == "frame") {
            assert_jpeg(frame);
            break;
        }
        assert!(
            Instant::now() < deadline,
            "selected window did not produce a frame"
        );
        thread::sleep(Duration::from_millis(50));
    }
    eprintln!("Lock this Windows test desktop now. Unlock before checking the test result.");
    let deadline = Instant::now() + Duration::from_secs(60);
    while desktop::interactive() {
        assert!(Instant::now() < deadline, "desktop did not lock");
        thread::sleep(Duration::from_millis(50));
    }
    let frames = fixture.sharing.monitor();
    assert_eq!(frames.len(), 1);
    assert_eq!(frames[0]["state"], "unavailable");
    assert_eq!(frames[0]["reason"], "locked");
    assert!(frames[0].get("base64").is_none());
    fixture.assert_empty();
}

fn assert_selection_ack(reply: &Value, count: usize) -> Vec<Value> {
    assert_eq!(reply["state"], "sharing");
    let sources = reply["sources"].as_array().unwrap();
    assert_eq!(sources.len(), count);
    sources
        .iter()
        .map(|source| {
            assert_eq!(source["state"], "unavailable");
            assert_eq!(source["reason"], "starting");
            assert_eq!(source["sequence"], 0);
            assert!(source.get("base64").is_none());
            json!({"sourceId":source["sourceId"],"sequence":0})
        })
        .collect()
}

fn assert_cancelled_selection(fixture: &mut Fixture, env: &Envelope) {
    assert_eq!(
        fixture
            .sharing
            .handle(&start(), env, &fixture.stop())
            .unwrap(),
        ended("cancelled")
    );
}

fn assert_jpeg(frame: &Value) {
    assert_eq!(frame["mime"], "image/jpeg");
    for axis in ["width", "height"] {
        assert!((1..=1280).contains(&frame[axis].as_u64().unwrap()));
    }
    let bytes = STANDARD.decode(frame["base64"].as_str().unwrap()).unwrap();
    assert!(bytes.len() <= 1_048_576);
    assert!(bytes.starts_with(&[0xff, 0xd8]));
    assert!(bytes.ends_with(&[0xff, 0xd9]));
}
