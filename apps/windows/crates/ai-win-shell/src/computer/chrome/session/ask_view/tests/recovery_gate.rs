use super::*;

#[test]
fn selected_ask_keeps_text_and_pairing_available_when_recovery_lease_is_busy() {
    let (fixture, lease) = Fixture::with_recovery_conflict(true);
    let (link, rx) = fixture.connect(&fixture.secret);
    assert_eq!(take(&rx, |v| v["t"] == "welcome")["paired"], true);
    assert!(fixture.channel.reload_capture_recovery().is_err());

    fixture
        .channel
        .receive(&link, ask("refused-page", None, "https://example.invalid/"))
        .unwrap();
    assert_eq!(
        take(&rx, |v| v["t"] == "ask.failed")["requestId"],
        "refused-page"
    );
    assert_eq!(fixture.backend.counts(), (0, 0));
    fixture
        .channel
        .receive(&link, ask("unblocked-text", None, ""))
        .unwrap();
    assert_eq!(take(&rx, |v| v["t"] == "ask.accepted")["runId"], FIRST);
    assert!(fixture.backend.submitted()[0].get("computer").is_none());

    drop(lease);
    fixture.channel.reload_capture_recovery().unwrap();
    assert!(
        fixture
            .channel
            .devices
            .claim(&[DeviceResource::ScreenCapture])
            .is_err()
    );
    assert!(
        !fixture
            .channel
            .inner
            .lock()
            .unwrap()
            .runs
            .captures
            .allows_page()
    );
}

#[test]
fn control_reconnection_during_task_submission_keeps_the_answer_without_a_page_grant() {
    let fixture = Fixture::new();
    let (link, rx) = fixture.connect(&fixture.secret);
    take(&rx, |frame| frame["t"] == "welcome");
    let (arrived, release) = fixture.backend.hold_submission();
    fixture
        .channel
        .receive(&link, ask("reconnect", None, "https://example.invalid/"))
        .unwrap();
    arrived.recv_timeout(Duration::from_secs(2)).unwrap();

    fixture
        .channel
        .connection_changed(ServiceConnectionChange::Disconnected(1));
    fixture.channel.disconnect_all();
    fixture
        .channel
        .connection_changed(ServiceConnectionChange::Connected(2));
    release.send(()).unwrap();
    assert_eq!(
        take(&rx, |frame| frame["t"] == "ask.accepted")["runId"],
        FIRST
    );
    loop {
        let frame = rx.recv_timeout(Duration::from_secs(2)).unwrap().to_value();
        assert_ne!(frame["t"], "tab.hand");
        if frame["runs"][0]["runId"] == FIRST {
            assert_eq!(frame["runs"][0]["tabs"], json!([]));
            break;
        }
    }
    assert!(fixture.channel.inner.lock().unwrap().runs.active.is_empty());
    fixture.activity(2, 1, FIRST, "completed");
    view(&rx, FIRST, "done");
    fixture.channel.poll_asks();
    take(&rx, |v| {
        v["runs"][0]["result"]["text"] == "The settled answer"
    });
}
