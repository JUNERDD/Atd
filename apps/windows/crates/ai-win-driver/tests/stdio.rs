#![cfg(windows)]

mod support;

use ai_win_driver_kit::*;
use std::{io::Read, time::Duration};
use support::Worker;

#[test]
fn ready_hello_target_rejection_and_eof() {
    let mut worker = Worker::spawn(None).unwrap();
    let hello = worker.ready();
    assert_eq!(hello.protocol_version, PROTOCOL_VERSION);
    assert_eq!(hello.generation, 79);
    for name in [
        "windowEvents",
        "keyScope",
        "occlusionKeepAlive",
        "offSpaceCapture",
    ] {
        assert!(
            hello
                .capabilities
                .iter()
                .any(|entry| entry.name == name && !entry.available)
        );
    }

    assert_eq!(
        worker
            .call(DriverRequest::Hello(DriverHelloRequest {
                client_protocol_version: 2
            }))
            .result,
        Some(DriverResult::Hello(hello))
    );
    let mismatch = worker.call(DriverRequest::Hello(DriverHelloRequest {
        client_protocol_version: 99,
    }));
    assert_eq!(
        mismatch.failure.unwrap().code,
        DriverRefusalCode::BadRequest
    );

    let failure = worker
        .call(DriverRequest::Probe(DriverProbeRequest {
            target: DriverTarget {
                pid: 1,
                window_id: 1,
            },
        }))
        .failure
        .unwrap();
    assert_eq!(failure.code, DriverRefusalCode::CapabilityUnavailable);
    assert!(!failure.may_have_dispatched);

    worker.close();
}

#[test]
fn framed_utf8_error_is_terminal_without_diagnostic_stdout() {
    let mut worker = Worker::spawn(None).unwrap();
    let _ = worker.ready();
    worker.raw(&[0, 0, 0, 1, 0xff]);
    worker.drop_input();
    let status = worker.wait(Duration::from_secs(5));
    assert!(!status.success());
    let mut stderr = String::new();
    worker.stderr.read_to_string(&mut stderr).unwrap();
    assert!(stderr.starts_with("atd-computer-driver: "));
    assert_eq!(worker.read_next().unwrap(), None);
}

#[test]
fn unsigned_parent_cannot_supply_grant_even_with_restricted_job() {
    let target = DriverTarget {
        pid: std::process::id(),
        window_id: 1,
    };
    let mut worker = Worker::spawn(Some((target, true))).unwrap();
    let hello = worker.ready();
    assert!(hello.capabilities.iter().all(|entry| !entry.available));
    assert!(
        hello
            .capabilities
            .iter()
            .all(|entry| entry.detail.as_deref()
                == Some("The Atd shell connection could not be verified"))
    );
    assert_refuses_all(&mut worker, target);
    worker.close();
}

fn assert_refuses_all(worker: &mut Worker, target: DriverTarget) {
    for request in [
        DriverRequest::Probe(DriverProbeRequest { target }),
        DriverRequest::Prepare(DriverPrepareRequest {
            target,
            enable_web_accessibility: true,
            occlusion_keep_alive: true,
        }),
        DriverRequest::Snapshot(DriverSnapshotRequest {
            target,
            max_elements: Some(10),
            max_depth: Some(1),
        }),
        DriverRequest::Capture(DriverCaptureRequest {
            target,
            max_long_edge: Some(128),
        }),
        key(target),
        DriverRequest::Release(DriverReleaseRequest { target }),
        DriverRequest::Cancel(DriverCancelRequest { cancel_id: 1 }),
    ] {
        let reply = worker.call(request);
        assert!(reply.result.is_none(), "{reply:?}");
        let failure = reply.failure.unwrap();
        assert_eq!(failure.code, DriverRefusalCode::CapabilityUnavailable);
        assert_eq!(
            failure.message.as_deref(),
            Some("The Atd shell connection could not be verified")
        );
        assert!(!failure.may_have_dispatched);
    }
}

fn key(target: DriverTarget) -> DriverRequest {
    DriverRequest::Perform(DriverPerformRequest {
        target,
        primitive: DriverPrimitive::Keys {
            chord: "home".into(),
        },
        route_allow: vec![DriverRoute::Keys],
        deadline_milliseconds: 1000.0,
        user_typed_within_guard: false,
    })
}

#[test]
#[ignore = "run tests/run-signed-fixture.mjs in an attended Windows session"]
fn scoped_uia_foreground_policy_and_password_refusal() {
    let fixture = support::fixture::Fixture::start();
    let mut unrestricted = Worker::spawn_staged(Some((fixture.target, true)), false).unwrap();
    assert!(
        unrestricted
            .ready()
            .capabilities
            .iter()
            .all(|entry| !entry.available)
    );
    assert_refuses_all(&mut unrestricted, fixture.target);
    unrestricted.close();

    fixture.add_snapshot_label();
    let mut worker = Worker::spawn_staged(Some((fixture.target, false)), true).unwrap();
    let hello = worker.ready();
    assert!(
        hello
            .capabilities
            .iter()
            .any(|entry| entry.name == "accessibility" && entry.available)
    );
    let mut other = fixture.target;
    other.window_id += 1;
    let unrelated = worker.call(DriverRequest::Probe(DriverProbeRequest { target: other }));
    assert_eq!(
        unrelated.failure.unwrap().code,
        DriverRefusalCode::TargetGone
    );

    let snapshot = worker.call(DriverRequest::Snapshot(DriverSnapshotRequest {
        target: fixture.target,
        max_elements: Some(30),
        max_depth: Some(6),
    }));
    let Some(DriverResult::Snapshot(snapshot)) = snapshot.result else {
        panic!("expected fixture snapshot, got {:?}", snapshot.failure);
    };
    assert_eq!(snapshot.target, fixture.target);
    assert_eq!(
        snapshot.window_title.as_deref(),
        Some("Atd driver permission fixture")
    );
    assert!(
        snapshot
            .elements
            .iter()
            .any(|element| element.role == "AXTextField")
    );
    let label = snapshot
        .elements
        .iter()
        .find(|element| element.label.as_deref() == Some("Atd stable snapshot label"))
        .expect("The stable ordinary label is published");
    assert!(
        label
            .parent_index
            .is_some_and(|parent| parent < label.index)
    );
    assert!(
        snapshot
            .elements
            .iter()
            .enumerate()
            .all(|(index, element)| {
                element.index == index && element.parent_index.is_none_or(|parent| parent < index)
            })
    );
    assert!(!format!("{:?}", snapshot.elements).contains("Atd fixture sentinel"));
    let edit = snapshot
        .elements
        .iter()
        .find(|element| element.role == "AXTextField")
        .unwrap();
    let value = worker.call(DriverRequest::Perform(DriverPerformRequest {
        target: fixture.target,
        primitive: DriverPrimitive::AxSetValue {
            element: format!("{}.e{}", snapshot.snapshot_id, edit.index),
            value: "Atd set value from exact v2 route".into(),
        },
        route_allow: vec![DriverRoute::AxText],
        deadline_milliseconds: 2000.0,
        user_typed_within_guard: false,
    }));
    assert!(
        matches!(value.result, Some(DriverResult::Perform(DriverPerformResult { receipt }))
        if receipt.route == DriverRoute::AxText && receipt.dispatched),
        "{:?}",
        value.failure
    );
    assert_eq!(fixture.ordinary_text(), "Atd set value from exact v2 route");

    let denied = worker.call(key(fixture.target)).failure.unwrap();
    assert_eq!(denied.code, DriverRefusalCode::NoRoute);
    assert!(!denied.may_have_dispatched);
    let released = worker.call(DriverRequest::Release(DriverReleaseRequest {
        target: fixture.target,
    }));
    assert_eq!(
        released.result,
        Some(DriverResult::Release(DriverAck { ok: true }))
    );
    let after_release = worker.call(DriverRequest::Probe(DriverProbeRequest {
        target: fixture.target,
    }));
    assert_eq!(
        after_release.failure.unwrap().code,
        DriverRefusalCode::CapabilityUnavailable
    );
    worker.close();

    fixture.focus_ordinary_edit();
    let mut worker = Worker::spawn_staged(Some((fixture.target, true)), true).unwrap();
    let _ = worker.ready();
    std::thread::sleep(Duration::from_millis(350));
    let observation = worker.call(DriverRequest::Snapshot(DriverSnapshotRequest {
        target: fixture.target,
        max_elements: Some(30),
        max_depth: Some(6),
    }));
    assert!(
        matches!(observation.result, Some(DriverResult::Snapshot(_))),
        "{:?}",
        observation.failure
    );
    let ordinary = worker.call(key(fixture.target));
    let Some(DriverResult::Perform(result)) = ordinary.result else {
        panic!(
            "expected input to the fixture's ordinary edit, got {:?}",
            ordinary.failure
        );
    };
    assert!(result.receipt.dispatched);
    assert_eq!(result.receipt.route, DriverRoute::Keys);

    fixture.show_password();
    fixture.focus_password();
    // The fixture's own Home packet also updates the Windows last-input timestamp.
    std::thread::sleep(Duration::from_millis(350));
    let snapshot = worker.call(DriverRequest::Snapshot(DriverSnapshotRequest {
        target: fixture.target,
        max_elements: Some(30),
        max_depth: Some(6),
    }));
    let Some(DriverResult::Snapshot(snapshot)) = snapshot.result else {
        panic!(
            "expected fixture snapshot with protected field, got {:?}",
            snapshot.failure
        );
    };
    assert!(!format!("{:?}", snapshot.elements).contains("Atd fixture sentinel"));
    assert_eq!(
        snapshot
            .elements
            .iter()
            .filter(|entry| entry.role == "AXTextField")
            .count(),
        1
    );
    let denied = worker.call(key(fixture.target)).failure.unwrap();
    assert_eq!(denied.code, DriverRefusalCode::SecureInput);
    assert!(!denied.may_have_dispatched);
    let capture = worker
        .call(DriverRequest::Capture(DriverCaptureRequest {
            target: fixture.target,
            max_long_edge: Some(512),
        }))
        .failure
        .unwrap();
    assert_eq!(capture.code, DriverRefusalCode::SecureInput);
    assert!(!capture.may_have_dispatched);
    worker.close();
}
