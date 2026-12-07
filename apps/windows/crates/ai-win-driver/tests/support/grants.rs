use super::{FixtureGrant, Worker, fixture::Fixture};
use ai_win_driver_kit::*;
use std::{
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    time::Duration,
};
use windows::Win32::{
    Foundation::{HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT},
    System::Threading::{CreateEventW, WaitForSingleObject},
};

#[test]
#[ignore = "run tests/run-signed-fixture.mjs in an attended Windows session"]
fn signed_grants_reject_stale_identity_and_cancel_only_active_request() {
    let fixture = Fixture::start();
    let target = fixture.target;
    let probe = || DriverRequest::Probe(DriverProbeRequest { target });
    let mut wrong_process = FixtureGrant::new(target, false);
    wrong_process.created += 1;
    let mut expired = FixtureGrant::new(target, false);
    expired.expires = FixtureGrant::now() - 1;
    let mut wrong_marker = FixtureGrant::new(target, false);
    wrong_marker.property = "Atd.Computer.Selection.00000000-0000-0000-0000-000000000000";
    for (grant, expected) in [
        (wrong_process, DriverRefusalCode::TargetGone),
        (expired, DriverRefusalCode::Cancelled),
        (wrong_marker, DriverRefusalCode::TargetGone),
    ] {
        let mut worker = Worker::spawn_staged_with(Some(grant), true).unwrap();
        let _ = worker.ready();
        let failure = worker.call(probe()).failure.unwrap();
        assert_eq!(failure.code, expected);
        assert!(!failure.may_have_dispatched);
        worker.close();
    }

    // SAFETY: Construct an unnamed, initially clear manual-reset event for this fixture only.
    let event =
        unsafe { OwnedHandle::from_raw_handle(CreateEventW(None, true, false, None).unwrap().0) };
    let mut grant = FixtureGrant::new(target, false);
    grant.revocation_event = Some(event.try_clone().unwrap());
    let mut worker = Worker::spawn_staged_with(Some(grant), true).unwrap();
    let _ = worker.ready();
    let (entered, unblock) = fixture.pause_provider();
    let request = worker.send(DriverRequest::Snapshot(DriverSnapshotRequest {
        target,
        max_elements: Some(10),
        max_depth: Some(3),
    }));
    entered
        .recv_timeout(Duration::from_secs(5))
        .expect("fixture provider saw the real UIA request");
    let wrong_target = DriverTarget {
        window_id: target.window_id + 1,
        ..target
    };
    let wrong_release = worker.call(DriverRequest::Release(DriverReleaseRequest {
        target: wrong_target,
    }));
    assert!(wrong_release.failure.is_some());
    let cancelled = worker.call(DriverRequest::Cancel(DriverCancelRequest {
        cancel_id: request,
    }));
    assert_eq!(
        cancelled.result,
        Some(DriverResult::Cancel(DriverAck { ok: true }))
    );
    let _ = unblock.send(());
    let done = worker.response();
    assert_eq!(done.id, request);
    let failure = done.failure.unwrap();
    assert_eq!(failure.code, DriverRefusalCode::Cancelled);
    assert!(!failure.may_have_dispatched);

    let duplicate = worker.call(DriverRequest::Cancel(DriverCancelRequest {
        cancel_id: request,
    }));
    assert_eq!(
        duplicate.result,
        Some(DriverResult::Cancel(DriverAck { ok: true }))
    );
    assert!(matches!(
        worker.call(probe()).result,
        Some(DriverResult::Probe(_))
    ));
    let wrong_idle = worker.call(DriverRequest::Release(DriverReleaseRequest {
        target: wrong_target,
    }));
    assert_eq!(
        wrong_idle.failure.unwrap().code,
        DriverRefusalCode::TargetGone
    );
    assert!(matches!(
        worker.call(probe()).result,
        Some(DriverResult::Probe(_))
    ));
    // SAFETY: This test owns the original observer handle; the driver only inherits a signal copy.
    let after_cancel = unsafe { WaitForSingleObject(HANDLE(event.as_raw_handle()), 0) };
    assert_eq!(after_cancel, WAIT_TIMEOUT);
    fixture.remove_marker();
    // SAFETY: The same retained event stays valid throughout the bounded observation.
    let after_marker_removed = unsafe { WaitForSingleObject(HANDLE(event.as_raw_handle()), 3000) };
    assert_eq!(after_marker_removed, WAIT_OBJECT_0);
    assert_eq!(
        worker.call(probe()).failure.unwrap().code,
        DriverRefusalCode::TargetGone
    );
    worker.close();
}
