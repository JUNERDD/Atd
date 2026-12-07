use super::{
    controls::{Action, Control},
    *,
};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

#[link(name = "kernel32")]
unsafe extern "system" {
    fn QueryPerformanceCounter(counter: *mut i64) -> i32;
    fn QueryPerformanceFrequency(frequency: *mut i64) -> i32;
}

#[test]
fn wgc_timestamp_must_follow_the_qpc_cutoff() {
    let before = OffsetDateTime::now_utc();
    let (mut ticks, mut frequency) = (0, 0);
    // SAFETY: Kernel32 initializes both local i64 values through the supplied pointers.
    unsafe {
        assert_ne!(QueryPerformanceCounter(&mut ticks), 0);
        assert_ne!(QueryPerformanceFrequency(&mut frequency), 0);
    }
    assert!(frequency > 0);
    let qpc = i64::try_from(i128::from(ticks) * 10_000_000 / i128::from(frequency)).unwrap();
    let frame = (qpc / 2).max(qpc - 20_000_000);
    assert!(frame > 0);
    let credited_age = time::Duration::nanoseconds((qpc - frame) * 100);
    let timestamp = capture_epoch::captured_at(frame, frame - 1)
        .unwrap()
        .unwrap();
    let after = OffsetDateTime::now_utc();
    let timestamp = OffsetDateTime::parse(&timestamp, &Rfc3339).unwrap();
    let clock_sampling_margin = time::Duration::milliseconds(100);
    assert!(timestamp >= before - credited_age - clock_sampling_margin);
    assert!(timestamp <= after - credited_age + clock_sampling_margin);
    for (frame, cutoff) in [(frame, frame), (frame, qpc), (0, -1), (i64::MAX, 0)] {
        assert!(capture_epoch::captured_at(frame, cutoff).unwrap().is_none());
    }
}

#[test]
#[ignore = "requires an unlocked Windows desktop and a system picker selection of the fixture window"]
fn protected_focus_invalidates_prior_wgc_pixels_and_revokes_live_capture() {
    let mut fixture = Fixture::new();
    let environment = envelope();
    fixture.expect_selection(0);
    fixture
        .sharing
        .handle(&start(), &environment, &fixture.stop())
        .unwrap();
    fixture.control(Action::Focus(Control::Ordinary));
    let prior = next_jpeg(&mut fixture, &environment);
    let prior_sequence = prior["sequence"].as_u64().unwrap();
    let (ordinary, old_cutoff) = epoch(&mut fixture);

    fixture.control(Action::Focus(Control::Protected));
    wait_for_focus_change(&fixture, ordinary, false);
    let (protected, _) = epoch(&mut fixture);
    fixture.control(Action::Repaint(true));
    thread::sleep(Duration::from_millis(150));
    // Exercise a complete protection transition between samples. The active lease should survive
    // returning to normal focus, and no frame captured before the new QPC cutoff may be returned.
    fixture.control(Action::Focus(Control::Ordinary));
    wait_for_focus_change(&fixture, protected, true);
    let cutoff_lower_bound = OffsetDateTime::now_utc();
    let (resumed, cutoff) = epoch(&mut fixture);
    assert_ne!(resumed, ordinary);
    assert!(cutoff > old_cutoff);
    let monitor = fixture.sharing.monitor();
    assert_eq!(monitor.len(), 1);
    if monitor[0]["state"] == "unavailable" {
        assert_eq!(monitor[0]["reason"], "starting");
        assert_no_pixels(&monitor[0]);
    } else {
        assert_fresh_jpeg(&monitor[0], prior_sequence, cutoff_lower_bound);
    }
    assert_eq!(fixture.sharing.previews().len(), 1);
    assert_eq!(fixture.devices.held(), [DeviceResource::ScreenCapture]);

    let new_frame = next_jpeg(&mut fixture, &environment);
    assert_fresh_jpeg(&new_frame, prior_sequence, cutoff_lower_bound);
    let (ordinary, _) = epoch(&mut fixture);
    fixture.control(Action::Focus(Control::Protected));
    wait_for_focus_change(&fixture, ordinary, false);
    let reply = read(&mut fixture, &environment);
    assert_eq!(reply.len(), 1);
    assert_eq!(reply[0]["state"], "unavailable");
    assert_eq!(reply[0]["reason"], "permission");
    assert_no_pixels(&reply[0]);
    fixture.assert_empty();
}

fn epoch(fixture: &mut Fixture) -> (u64, i64) {
    let watch = fixture.sharing.privacy.as_mut().unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        if let Some(epoch) = watch.start_sample() {
            return epoch;
        }
        assert!(
            Instant::now() < deadline,
            "protection observer did not settle"
        );
        thread::sleep(Duration::from_millis(25));
    }
}

fn wait_for_focus_change(fixture: &Fixture, prior: u64, allowed: bool) {
    let watch = fixture.sharing.privacy.as_ref().unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while watch.current(prior) || desktop::capture_allowed() != allowed {
        assert!(
            Instant::now() < deadline,
            "fixture focus did not invalidate the previous generation"
        );
        thread::sleep(Duration::from_millis(25));
    }
}

fn read(fixture: &mut Fixture, environment: &Value) -> Vec<Value> {
    let reply = fixture
        .sharing
        .handle(
            &json!({"kind":"screenShare","mode":"read","timeoutMs":0}),
            environment,
            &|| false,
        )
        .unwrap();
    reply["sources"].as_array().unwrap().clone()
}

fn next_jpeg(fixture: &mut Fixture, environment: &Value) -> Value {
    let deadline = Instant::now() + Duration::from_secs(15);
    let mut alternate = false;
    loop {
        fixture.control(Action::Repaint(alternate));
        alternate = !alternate;
        let sources = read(fixture, environment);
        assert_eq!(sources.len(), 1);
        if sources[0]["state"] == "frame" {
            assert_jpeg(&sources[0]);
            return sources.into_iter().next().unwrap();
        }
        assert_eq!(sources[0]["reason"], "starting");
        assert!(
            Instant::now() < deadline,
            "fixture WGC source did not supply a fresh frame"
        );
        thread::sleep(Duration::from_millis(50));
    }
}

fn assert_no_pixels(frame: &Value) {
    for key in ["base64", "capturedAt", "mime", "width", "height"] {
        assert!(frame.get(key).is_none(), "unavailable frame retained {key}");
    }
}

fn assert_fresh_jpeg(frame: &Value, prior: u64, cutoff_lower_bound: OffsetDateTime) {
    assert_eq!(frame["state"], "frame");
    assert_jpeg(frame);
    assert!(frame["sequence"].as_u64().unwrap() > prior);
    let captured = OffsetDateTime::parse(frame["capturedAt"].as_str().unwrap(), &Rfc3339).unwrap();
    assert!(captured >= cutoff_lower_bound - time::Duration::milliseconds(50));
}
