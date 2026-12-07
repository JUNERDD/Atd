use super::*;
use serde_json::json;
use std::{rc::Rc, sync::mpsc, thread, time::Duration};

#[test]
fn work_on_another_thread_wakes_the_sta_and_preserves_the_original_responder() {
    let (wake, wakes) = mpsc::channel();
    let mut calls = RendererCalls::new(Arc::new(move || wake.send(()).unwrap()));
    let document = ReplyDocument::default();
    let original = Rc::new(1);
    let call = calls.begin(document.lifetime(), original.clone()).unwrap();
    assert!(calls.drain().is_empty());
    let worker = thread::spawn(move || {
        assert!(call.is_active());
        call.complete(Ok(json!({"done":true})));
    });
    wakes.recv_timeout(Duration::from_secs(5)).unwrap();
    let completed = calls.drain();
    worker.join().unwrap();
    assert_eq!(completed.len(), 1);
    assert!(Rc::ptr_eq(&completed[0].0, &original));
    assert_eq!(completed[0].1, Ok(json!({"done":true})));
    assert!(calls.drain().is_empty());
    assert!(wakes.try_recv().is_err());
}

#[test]
fn synchronous_completion_and_abandoned_worker_each_get_one_response() {
    let (wake, wakes) = mpsc::channel();
    let mut calls = RendererCalls::new(Arc::new(move || wake.send(()).unwrap()));
    let document = ReplyDocument::default();
    calls
        .begin(document.lifetime(), 1)
        .unwrap()
        .complete(Ok(json!({})));
    let abandoned = calls.begin(document.lifetime(), 2).unwrap();
    thread::spawn(move || drop(abandoned)).join().unwrap();
    let responses = calls.drain();
    assert_eq!(responses.len(), 2);
    assert!(responses.contains(&(1, Ok(json!({})))));
    assert!(
        responses
            .iter()
            .any(|(id, result)| *id == 2 && result.is_err())
    );
    assert_eq!(wakes.try_iter().count(), 2);
    assert!(calls.drain().is_empty());
}

#[test]
fn retiring_a_document_discards_waiting_and_completed_calls_before_id_reuse() {
    let (wake, wakes) = mpsc::channel();
    let mut calls = RendererCalls::new(Arc::new(move || wake.send(()).unwrap()));
    let mut page = ReplyDocument::default();
    let expired = page.lifetime();
    let waiting = calls.begin(expired.clone(), 1).unwrap();
    calls
        .begin(expired.clone(), 2)
        .unwrap()
        .complete(Ok(json!("old")));
    page.unload();
    assert!(!waiting.is_active());
    assert!(calls.begin(expired, 3).is_err());
    let current = calls.begin(page.lifetime(), 1).unwrap();
    thread::spawn(move || waiting.complete(Ok(json!("late"))))
        .join()
        .unwrap();
    assert!(calls.drain().is_empty());
    current.complete(Ok(json!("current")));
    assert_eq!(calls.drain(), [(1, Ok(json!("current")))]);
    assert_eq!(wakes.try_iter().count(), 2);
}

#[test]
fn full_queue_rejects_new_work_and_recovers_its_slots_when_the_document_closes() {
    let mut calls = RendererCalls::new(Arc::new(|| {}));
    let mut old = ReplyDocument::default();
    let current = ReplyDocument::default();
    let handles: Vec<_> = (0..MAX_PENDING)
        .map(|id| calls.begin(old.lifetime(), id).unwrap())
        .collect();
    assert!(calls.begin(current.lifetime(), MAX_PENDING).is_err());
    assert!(old.close());
    assert!(!old.close());
    old.unload();
    assert!(!old.is_open());
    assert!(calls.begin(old.lifetime(), MAX_PENDING).is_err());
    assert!(handles.iter().all(|handle| !handle.is_active()));
    let replacement = calls.begin(current.lifetime(), MAX_PENDING).unwrap();
    assert!(!old.close());
    assert!(replacement.is_active());
    replacement.complete(Ok(json!("replacement")));
    drop(handles);
    let responses = calls.drain();
    assert_eq!(responses, [(MAX_PENDING, Ok(json!("replacement")))]);
}

#[test]
fn shutdown_invalidates_work_before_the_providers_stop_even_if_the_page_is_live() {
    let mut calls = RendererCalls::new(Arc::new(|| panic!("unexpected wake after shutdown")));
    let document = ReplyDocument::default();
    let first = calls.begin(document.lifetime(), 1).unwrap();
    let second = calls.begin(document.lifetime(), 2).unwrap();
    calls.close();
    calls.close();
    assert!(!first.is_active());
    first.complete(Ok(json!(true)));
    drop(second);
    assert!(calls.begin(document.lifetime(), 3).is_err());
    assert!(calls.drain().is_empty());
}
