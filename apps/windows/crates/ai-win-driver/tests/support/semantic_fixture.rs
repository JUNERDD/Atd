use super::{Worker, fixture::Fixture};
use ai_win_driver_kit::*;
use std::{thread, time::Duration};

#[test]
#[ignore = "run tests/run-signed-fixture.mjs in an attended Windows session"]
fn background_write_requires_bound_protection_without_activation() {
    let fixture = Fixture::start();
    fixture.focus_ordinary_edit();
    let target = fixture.target;
    let mut worker = Worker::spawn_staged(Some((target, false)), true).unwrap();
    let _ = worker.ready();
    thread::sleep(Duration::from_millis(350));
    let observation = worker.call(DriverRequest::Snapshot(DriverSnapshotRequest {
        target,
        max_elements: Some(20),
        max_depth: Some(6),
    }));
    let Some(DriverResult::Snapshot(snapshot)) = observation.result else {
        panic!(
            "expected a snapshot of the ordinary fixture, got {:?}",
            observation.failure
        );
    };
    let edit = snapshot
        .elements
        .iter()
        .find(|entry| entry.role == "AXTextField" && entry.focused == Some(true))
        .expect("ordinary edit in the selected fixture");
    let token = format!("{}.e{}", snapshot.snapshot_id, edit.index);
    fixture.show_previous_for(worker.pid());
    assert!(fixture.previous_is_foreground());
    let request = |value: &str| {
        DriverRequest::Perform(DriverPerformRequest {
            target,
            primitive: DriverPrimitive::AxSetValue {
                element: token.clone(),
                value: value.into(),
            },
            route_allow: vec![DriverRoute::AxText],
            deadline_milliseconds: 3000.0,
            user_typed_within_guard: false,
        })
    };
    let written = worker.call(request("ordinary background fixture"));
    let Some(DriverResult::Perform(DriverPerformResult { receipt })) = written.result else {
        panic!(
            "expected verified background write, got {:?}",
            written.failure
        );
    };
    assert!(receipt.dispatched);
    assert!(fixture.previous_is_foreground());
    assert_eq!(fixture.ordinary_text(), "ordinary background fixture");

    fixture.protect_ordinary_ancestor();
    let rejected = worker.call(request("forbidden after reparent"));
    let failure = rejected
        .failure
        .expect("the new protected ancestor must stop the write");
    assert!(!failure.may_have_dispatched);
    assert!(matches!(
        failure.code,
        DriverRefusalCode::SecureInput | DriverRefusalCode::StaleElement
    ));
    assert!(fixture.previous_is_foreground());
    assert_eq!(fixture.ordinary_text(), "ordinary background fixture");
    worker.close();
}
