#[path = "../../ai-win-shell/src/computer/sharing/delivery.rs"]
mod delivery;

use delivery::{
    SourceLifetime, WatchGuard, cursors, guard, redact, selection_status, shared_frame, source_id,
};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};

static GENERATION: AtomicU64 = AtomicU64::new(1);
static CHANGING_GENERATION: AtomicU64 = AtomicU64::new(1);

fn watch(stopped: Arc<AtomicBool>) -> WatchGuard {
    WatchGuard::new(stopped, Arc::default(), &GENERATION, 1)
}

fn frame(id: &str, state: &str) -> Value {
    let mut frame = json!({
        "sourceId": source_id(id),
        "label": "synthetic",
        "sequence": 7,
        "checkedAt": "sample",
        "state": state,
    });
    if state == "frame" {
        frame["base64"] = json!("/9j/2Q==");
        frame["mime"] = json!("image/jpeg");
        frame["width"] = json!(4);
        frame["height"] = json!(4);
        frame["capturedAt"] = json!("sample");
    }
    frame
}

fn until() -> Instant {
    Instant::now() + Duration::from_secs(30)
}

#[test]
fn normal_frame_and_unchanged_capture_only_their_shared_sources() {
    let lifetime = SourceLifetime::new(1);
    let unrelated = json!({"sourceId": "browser-target", "sequence": 99, "state": "frame"});
    let unavailable = frame("no-pixels", "unavailable");
    let frames = [
        frame("changed", "frame"),
        unrelated.clone(),
        unavailable.clone(),
        frame("unchanged", "unchanged"),
    ];
    let mut requested = Vec::new();
    let delivery = guard(
        &frames,
        until(),
        Some(watch(Arc::default())),
        |id, sequence| {
            requested.push((id.to_owned(), sequence));
            Some(lifetime.clone())
        },
    )
    .unwrap();
    assert_eq!(
        requested,
        [(source_id("changed"), 7), (source_id("unchanged"), 7)]
    );
    assert!(delivery());
    assert!(guard(&[unrelated, unavailable], until(), None, |_, _| panic!()).is_none());
}

#[test]
fn late_closure_between_queueing_and_sending_revokes_pixels_on_the_receiving_thread() {
    let lifetime = SourceLifetime::new(1);
    let delivery = guard(
        &[frame("one", "frame")],
        until(),
        Some(watch(Arc::default())),
        |_, _| Some(lifetime.clone()),
    )
    .unwrap();
    assert!(delivery());
    let (send, receive) = mpsc::channel();
    let sender = std::thread::spawn(move || {
        receive.recv().unwrap();
        delivery()
    });
    lifetime.revoke();
    send.send(()).unwrap();
    assert!(!sender.join().unwrap());
}

#[test]
fn four_source_payload_fails_as_a_unit_and_remaining_sources_can_be_retried() {
    let mut sources: BTreeMap<_, _> = ["one", "two", "three", "four"]
        .into_iter()
        .map(|id| (source_id(id), SourceLifetime::new(1)))
        .collect();
    let frames = ["one", "two", "three", "four"].map(|id| frame(id, "frame"));
    let make = |frames: &[Value], sources: &BTreeMap<String, SourceLifetime>| {
        guard(frames, until(), Some(watch(Arc::default())), |id, _| {
            sources.get(id).cloned()
        })
        .unwrap()
    };
    let combined = make(&frames, &sources);
    let surviving = make(&frames[2..3], &sources);
    assert!(combined());
    assert!(surviving());
    let closed = source_id("two");
    sources[&closed].revoke();
    sources.remove(&closed);
    assert!(!combined());
    assert!(surviving());
    assert!(!make(&frames, &sources)());
    let retry = [frames[0].clone(), frames[2].clone(), frames[3].clone()];
    assert!(make(&retry, &sources)());
}

#[test]
fn expiry_while_queued_refuses_even_a_live_unchanged_source() {
    let lifetime = SourceLifetime::new(1);
    let deadline = Instant::now() + Duration::from_millis(10);
    let queued = guard(
        &[frame("one", "unchanged")],
        deadline,
        Some(watch(Arc::default())),
        |_, _| Some(lifetime.clone()),
    )
    .unwrap();
    while Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(1));
    }
    assert!(!lifetime.closed());
    assert!(!queued());
}

#[test]
fn a_watch_generation_change_and_shutdown_are_checked_at_delivery() {
    let lifetime = SourceLifetime::new(1);
    let stopped = Arc::new(AtomicBool::new(false));
    let make = |expected| {
        let watch = WatchGuard::new(
            stopped.clone(),
            Arc::default(),
            &CHANGING_GENERATION,
            expected,
        );
        guard(&[frame("one", "frame")], until(), Some(watch), |_, _| {
            Some(lifetime.clone())
        })
        .unwrap()
    };
    let old = make(1);
    assert!(old());
    CHANGING_GENERATION.fetch_add(1, Ordering::AcqRel);
    assert!(!old());
    let new = make(2);
    assert!(new());
    stopped.store(true, Ordering::Release);
    assert!(!new());
}

#[test]
fn a_removed_source_is_recognizable_and_a_redacted_frame_keeps_no_image() {
    let mut stale = frame("removed", "frame");
    assert_eq!(shared_frame(&stale), Some("share-removed"));
    let queued = guard(
        std::slice::from_ref(&stale),
        until(),
        Some(watch(Arc::default())),
        |_, _| None,
    )
    .unwrap();
    assert!(!queued());
    redact(&mut stale, "after close".into(), "disconnected");
    assert_eq!(stale["sourceId"], "share-removed");
    assert_eq!(stale["sequence"], 7);
    assert_eq!(stale["state"], "unavailable");
    assert_eq!(stale["reason"], "disconnected");
    for field in ["base64", "capturedAt", "mime", "width", "height"] {
        assert!(stale.get(field).is_none());
    }
}

#[test]
fn each_consent_is_an_independent_qpc_floor_until_a_later_protection_change() {
    let original = SourceLifetime::new(10);
    let added = SourceLifetime::new(20);
    let frame = 15;
    assert!(frame > original.cutoff(5));
    assert!(frame <= added.cutoff(5));
    assert_eq!(original.cutoff(22), 22);
    assert_eq!(added.cutoff(22), 22);

    original.revoke();
    let selected_again = SourceLifetime::new(30);
    assert!(original.closed());
    assert!(!selected_again.closed());
    assert_eq!(added.cutoff(22), 22);
    assert_eq!(selected_again.cutoff(22), 30);
    assert!(frame <= selected_again.cutoff(22));
}

#[test]
fn two_watches_can_stop_independently_and_share_an_observer_generation() {
    let first_stop = Arc::new(AtomicBool::new(false));
    let second_stop = Arc::new(AtomicBool::new(false));
    let observer = Arc::new(AtomicBool::new(false));
    let first = WatchGuard::new(first_stop.clone(), observer.clone(), &GENERATION, 1);
    let second = WatchGuard::new(second_stop, observer.clone(), &GENERATION, 1);
    assert!(first.current() && second.current());
    first_stop.store(true, Ordering::Release);
    assert!(!first.current());
    assert!(second.current());
    observer.store(true, Ordering::Release);
    assert!(!second.current());
}

#[test]
fn a_control_acknowledgement_has_no_pixels_or_consumed_sequence() {
    let status = selection_status(&source_id("one"), "selected", "after consent".into());
    assert_eq!(status["sourceId"], "share-one");
    assert_eq!(status["label"], "selected");
    assert_eq!(status["state"], "unavailable");
    assert_eq!(status["reason"], "starting");
    assert_eq!(status["sequence"], 0);
    assert!(status.get("base64").is_none());
    assert!(guard(&[status], until(), None, |_, _| panic!()).is_none());
}

#[path = "../../ai-win-shell/src/computer/coordinator/frame_proofs.rs"]
mod frame_proofs;

#[test]
fn mixed_reply_and_individual_tiles_retain_the_proof_from_each_capture() {
    let native = Arc::new(AtomicBool::new(true));
    let captured_native = native.clone();
    let mut scopes = frame_proofs::Sources::new();
    scopes.insert(
        "window".into(),
        Arc::new(move || captured_native.load(Ordering::Acquire)),
    );
    let document = Arc::new(AtomicBool::new(true));
    let captured_document = document.clone();
    scopes.insert(
        "page".into(),
        Arc::new(move || captured_document.load(Ordering::Acquire)),
    );
    let selected = SourceLifetime::new(10);
    let frames = [
        frame("first", "frame"),
        json!({"sourceId":"page", "state":"frame"}),
        json!({"sourceId":"window", "state":"frame"}),
    ];
    let proofs = frame_proofs::bind(&frames, &scopes, |f| {
        guard(
            std::slice::from_ref(f),
            until(),
            Some(watch(Arc::default())),
            |_, _| Some(selected.clone()),
        )
    });
    assert!(proofs.values().all(|valid| valid()));
    document.store(false, Ordering::Release);
    assert!(!proofs.values().all(|valid| valid()));
    assert!(proofs["window"]() && proofs["share-first"]());
    selected.revoke();
    assert!(!proofs["share-first"]());
    assert!(proofs["window"]());
    native.store(false, Ordering::Release);
    assert!(!proofs["window"]());
    let unknown = frame_proofs::bind(
        &[json!({"state":"frame","sourceId":"superseded"})],
        &scopes,
        |_| None,
    );
    assert!(!unknown["superseded"]());
}

#[test]
fn full_membership_never_consumes_undelivered_frames_at_a_smaller_visual_budget() {
    let ids = ["one", "two", "three", "four"].map(source_id);
    let emitted_frames = [frame("one", "frame"), frame("two", "frame")];
    let positions = cursors(ids.iter().map(String::as_str));
    assert_eq!(positions.len(), 4);
    assert!(positions.iter().all(|entry| entry["sequence"] == 0));
    // ScreenShareBoard::read substitutes the delivered sequence only when a frame is present.
    let next: Vec<_> = positions
        .iter()
        .map(|cursor| {
            emitted_frames
                .iter()
                .find(|entry| entry["sourceId"] == cursor["sourceId"] && entry["state"] == "frame")
                .unwrap_or(cursor)["sequence"]
                .as_u64()
                .unwrap()
        })
        .collect();
    assert_eq!(next, [7, 7, 0, 0]);
}
