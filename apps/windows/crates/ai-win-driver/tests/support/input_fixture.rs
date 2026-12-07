use super::{Worker, fixture::Fixture};
use ai_win_driver_kit::*;
use std::{thread, time::Duration};

#[test]
#[ignore = "run tests/run-signed-fixture.mjs in an attended Windows session"]
fn foreground_input_stays_bound_to_observed_focus_and_pointer() {
    let fixture = Fixture::start();
    fixture.initialize_inputs();
    fixture.focus_ordinary_edit();
    let target = fixture.target;
    let mut worker = Worker::spawn_staged(Some((target, true)), true).unwrap();
    let _ = worker.ready();
    thread::sleep(Duration::from_millis(350));
    let observed = snapshot(&mut worker, target);
    assert_eq!(
        observed
            .elements
            .iter()
            .filter(|element| element.focused == Some(true) && element.role == "AXTextField")
            .count(),
        1
    );

    let key = || DriverPrimitive::Keys {
        chord: "home".into(),
    };
    let text = || DriverPrimitive::Text { text: "X".into() };
    fixture.focus_other_edit();
    assert_stale(&mut worker, target, key(), DriverRoute::Keys);
    assert_stale(&mut worker, target, text(), DriverRoute::Text);
    assert_eq!(fixture.ordinary_text(), "Atd ordinary fixture text");
    assert_eq!(fixture.other_text(), "second ordinary edit");

    fixture.focus_ordinary_edit();
    let observed = snapshot(&mut worker, target);
    assert_dispatched(&mut worker, target, key(), DriverRoute::Keys);
    assert_dispatched(&mut worker, target, text(), DriverRoute::Text);
    assert_eq!(fixture.ordinary_text(), "XAtd ordinary fixture text");
    assert_eq!(fixture.other_text(), "second ordinary edit");

    let first = observed
        .elements
        .iter()
        .find(|element| element.label.as_deref() == Some("First fixture button"))
        .expect("observed test button");
    let bounds = first.frame.unwrap();
    let point = DriverPoint {
        x: bounds.x + bounds.width / 2.0,
        y: bounds.y + bounds.height / 2.0,
    };
    let click = || DriverPrimitive::Pointer {
        point,
        click_count: 1,
    };
    assert_dispatched(&mut worker, target, click(), DriverRoute::Pointer);
    assert_eq!(fixture.button_clicks(), [1, 0]);
    let verified = snapshot(&mut worker, target);
    assert_ne!(verified.snapshot_id, observed.snapshot_id);
    assert!(
        verified
            .elements
            .iter()
            .any(|element| element.role == "AXStaticText"
                && element.label.as_deref() == Some("Order accepted")
                && element.offscreen == Some(false))
    );
    assert!(
        verified
            .elements
            .iter()
            .all(|element| element.value.is_none())
    );

    // The original stays at the exact observed rectangle while another control covers it.
    // An authorization based on the granted root and geometry alone would click this intruder.
    fixture.reposition_buttons(false);
    assert_stale(&mut worker, target, click(), DriverRoute::Pointer);
    assert_eq!(fixture.button_clicks(), [1, 0]);

    // The selected control then moves. Its old coordinates still hit an ordinary control,
    // so the driver must decline without moving the cursor or dispatching a button event.
    fixture.reposition_buttons(true);
    assert_stale(&mut worker, target, click(), DriverRoute::Pointer);
    assert_eq!(fixture.button_clicks(), [1, 0]);
    worker.close();
}

fn snapshot(worker: &mut Worker, target: DriverTarget) -> DriverSnapshotResult {
    let reply = worker.call(DriverRequest::Snapshot(DriverSnapshotRequest {
        target,
        max_elements: Some(30),
        max_depth: Some(6),
    }));
    let Some(DriverResult::Snapshot(snapshot)) = reply.result else {
        panic!("expected fixture snapshot, got {:?}", reply.failure)
    };
    snapshot
}

fn perform(
    worker: &mut Worker,
    target: DriverTarget,
    primitive: DriverPrimitive,
    route: DriverRoute,
) -> DriverResponseFrame {
    worker.call(DriverRequest::Perform(DriverPerformRequest {
        target,
        primitive,
        route_allow: vec![route],
        deadline_milliseconds: 3000.0,
        user_typed_within_guard: false,
    }))
}

fn assert_stale(
    worker: &mut Worker,
    target: DriverTarget,
    primitive: DriverPrimitive,
    route: DriverRoute,
) {
    let reply = perform(worker, target, primitive, route);
    let error = reply.failure.expect("stale input must be refused");
    assert_eq!(error.code, DriverRefusalCode::StaleElement, "{error:?}");
    assert!(!error.may_have_dispatched);
}

fn assert_dispatched(
    worker: &mut Worker,
    target: DriverTarget,
    primitive: DriverPrimitive,
    route: DriverRoute,
) {
    let reply = perform(worker, target, primitive, route);
    assert!(
        matches!(reply.result, Some(DriverResult::Perform(DriverPerformResult { receipt }))
        if receipt.route == route && receipt.dispatched),
        "{:?}",
        reply.failure
    );
}

#[test]
#[ignore = "run tests/run-signed-fixture.mjs in an attended Windows session"]
fn foreground_failure_keeps_activation_and_verifies_previous_window_restoration() {
    let fixture = Fixture::start();
    fixture.initialize_inputs();
    fixture.focus_ordinary_edit();
    let mut worker = Worker::spawn_staged(Some((fixture.target, true)), true).unwrap();
    let _ = worker.ready();
    thread::sleep(Duration::from_millis(350));
    let observed = snapshot(&mut worker, fixture.target);
    assert!(
        observed
            .elements
            .iter()
            .any(|element| element.focused == Some(true) && element.role == "AXTextField")
    );

    fixture.focus_other_edit();
    assert_ne!(
        fixture.show_previous_for(worker.pid()),
        fixture.target.window_id as usize
    );
    assert!(fixture.previous_is_foreground());
    let failed = perform(
        &mut worker,
        fixture.target,
        DriverPrimitive::Text {
            text: "Unsent".into(),
        },
        DriverRoute::Text,
    );
    let failure = failed
        .failure
        .expect("the stale focused control must still cause failure");
    assert!(matches!(
        failure.code,
        DriverRefusalCode::StaleElement | DriverRefusalCode::SecureInput
    ));
    assert!(!failure.may_have_dispatched);
    let trace = failure
        .foreground
        .expect("the driver entered the selected foreground before the refusal");
    assert!(trace.frontmost.target_raised);
    assert_eq!(trace.user_window_restored, Some(true));
    assert!(fixture.previous_is_foreground());
    assert_eq!(fixture.ordinary_text(), "Atd ordinary fixture text");
    assert_eq!(fixture.other_text(), "second ordinary edit");
    worker.close();
}

#[test]
#[ignore = "run tests/run-signed-fixture.mjs in an attended Windows session"]
fn ordinary_edit_cannot_receive_input_under_a_protected_native_ancestor() {
    let fixture = Fixture::start();
    fixture.focus_ordinary_edit();
    let selected = fixture.target;
    let mut worker = Worker::spawn_staged(Some((selected, true)), true).unwrap();
    let _ = worker.ready();
    thread::sleep(Duration::from_millis(350));
    let observed = snapshot(&mut worker, selected);
    let initial = observed
        .elements
        .iter()
        .find(|node| node.role == "AXTextField" && node.focused == Some(true))
        .expect("ordinary fixture edit initially focused");
    let token = format!("{}.e{}", observed.snapshot_id, initial.index);
    let set = |value: &str| DriverPrimitive::AxSetValue {
        element: token.clone(),
        value: value.into(),
    };
    assert_dispatched(
        &mut worker,
        selected,
        set("Ordinary value"),
        DriverRoute::AxText,
    );
    assert_eq!(fixture.ordinary_text(), "Ordinary value");

    fixture.protect_ordinary_ancestor();
    fixture.focus_ordinary_edit();
    for (primitive, route) in [
        (set("Forbidden replacement"), DriverRoute::AxText),
        (
            DriverPrimitive::Text {
                text: "Forbidden input".into(),
            },
            DriverRoute::Text,
        ),
    ] {
        let refusal = perform(&mut worker, selected, primitive, route)
            .failure
            .expect("protected ancestor must stop the write");
        assert_eq!(refusal.code, DriverRefusalCode::SecureInput);
        assert!(!refusal.may_have_dispatched);
        assert_eq!(fixture.ordinary_text(), "Ordinary value");
    }
    worker.close();
}

#[test]
#[ignore = "run tests/run-signed-fixture.mjs in an attended Windows session"]
fn click_failure_distinguishes_cursor_motion_from_a_delivered_first_button() {
    for (after_first, expected_clicks) in [(false, [0, 0]), (true, [1, 0])] {
        let fixture = Fixture::start();
        fixture.initialize_inputs();
        fixture.focus_ordinary_edit();
        fixture.arm_click_refusal(after_first);
        let selected = fixture.target;
        let mut worker = Worker::spawn_staged(Some((selected, true)), true).unwrap();
        let _ = worker.ready();
        thread::sleep(Duration::from_millis(350));
        let observed = snapshot(&mut worker, selected);
        let bounds = observed
            .elements
            .iter()
            .find(|node| node.label.as_deref() == Some("First fixture button"))
            .and_then(|node| node.frame)
            .expect("ordinary fixture button");
        let failure = perform(
            &mut worker,
            selected,
            DriverPrimitive::Pointer {
                point: DriverPoint {
                    x: bounds.x + bounds.width / 2.0,
                    y: bounds.y + bounds.height / 2.0,
                },
                click_count: 2,
            },
            DriverRoute::Pointer,
        )
        .failure
        .expect("the fixture moved the button at the chosen input edge");
        assert_eq!(failure.may_have_dispatched, after_first, "{failure:?}");
        assert_eq!(
            failure
                .foreground
                .as_ref()
                .and_then(|trace| trace.pointer_moved),
            Some(true)
        );
        assert_eq!(fixture.button_clicks(), expected_clicks);
        worker.close();
    }
}

#[test]
#[ignore = "run tests/run-signed-fixture.mjs in an attended Windows session"]
fn pointer_refuses_a_different_focus_protected_only_by_uia() {
    let fixture = Fixture::start();
    super::uia_password::arm();
    fixture.initialize_inputs();
    fixture.focus_ordinary_edit();
    let target = fixture.target;
    let mut worker = Worker::spawn_staged(Some((target, true)), true).unwrap();
    let _ = worker.ready();
    thread::sleep(Duration::from_millis(350));
    let observed = snapshot(&mut worker, target);
    let button = observed
        .elements
        .iter()
        .find(|node| node.label.as_deref() == Some("First fixture button"))
        .and_then(|node| node.frame)
        .expect("ordinary pointer target");
    fixture.focus_other_edit();
    fixture.show_previous_for(worker.pid());
    assert!(fixture.previous_is_foreground());

    let previous_queries = super::uia_password::password_queries();
    let refusal = perform(
        &mut worker,
        target,
        DriverPrimitive::Pointer {
            point: DriverPoint {
                x: button.x + button.width / 2.0,
                y: button.y + button.height / 2.0,
            },
            click_count: 1,
        },
        DriverRoute::Pointer,
    )
    .failure
    .expect("protected UIA focus must prevent pointer input to a different native child");
    assert_eq!(refusal.code, DriverRefusalCode::SecureInput, "{refusal:?}");
    assert!(!refusal.may_have_dispatched);
    assert!(super::uia_password::password_queries() > previous_queries);
    let front = refusal
        .foreground
        .expect("the selected window was activated");
    assert!(front.frontmost.target_raised);
    assert_eq!(front.pointer_moved, None);
    assert_eq!(fixture.button_clicks(), [0, 0]);
    worker.close();
}
