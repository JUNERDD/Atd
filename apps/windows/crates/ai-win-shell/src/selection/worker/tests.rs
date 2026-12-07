use super::*;

#[test]
fn cancellation_wins_over_an_already_completed_worker_read() {
    let (send, receive) = sync_channel(1);
    send.send(Ok(Answer::Text("synthetic content".into())))
        .unwrap();
    let cancel = Arc::new(AtomicBool::new(false));
    let pending = Pending {
        receive,
        cancel: cancel.clone(),
        deadline: Instant::now() + TIMEOUT,
        gate: Arc::new(|| false),
    };
    assert!(matches!(pending.poll(), Some(Err(Failure::Interrupted))));
    assert!(cancel.load(Ordering::Acquire));
}

#[test]
fn pending_probe_does_not_wait_for_the_worker_and_drop_revokes_its_request() {
    let (send, receive) = sync_channel(1);
    let cancel = Arc::new(AtomicBool::new(false));
    let pending = Pending {
        receive,
        cancel: cancel.clone(),
        deadline: Instant::now() + TIMEOUT,
        gate: Arc::new(|| true),
    };
    let start = Instant::now();
    for _ in 0..128 {
        assert!(pending.poll().is_none());
    }
    assert!(start.elapsed() < TIMEOUT / 2);
    drop(pending);
    assert!(cancel.load(Ordering::Acquire));
    assert!(send.send(Ok(Answer::Reserved(42))).is_err());
}

#[test]
fn timeout_discards_buffered_text_as_well_as_still_pending_work() {
    for completed in [false, true] {
        let (send, receive) = sync_channel(1);
        if completed {
            send.send(Ok(Answer::Text("fixture text".into()))).unwrap();
        }
        let cancel = Arc::new(AtomicBool::new(false));
        let pending = Pending {
            receive,
            cancel: cancel.clone(),
            deadline: Instant::now(),
            gate: Arc::new(|| true),
        };
        assert!(matches!(pending.poll(), Some(Err(Failure::Interrupted))));
        assert!(cancel.load(Ordering::Acquire));
    }
}

#[cfg(windows)]
#[path = "../fixtures/native-consent-cancel.rs"]
mod native_consent_cancel;
