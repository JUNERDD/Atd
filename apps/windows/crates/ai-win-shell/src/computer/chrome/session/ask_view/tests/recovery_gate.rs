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
