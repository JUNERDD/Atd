use super::*;

fn frame(data: &str) -> Value {
    json!({"socketId":"s","kind":"message","data":data})
}

#[test]
fn schedules_once_per_turn_and_batches_only_contiguous_socket_frames() {
    let mut outbox = BridgeOutbox::new(100);
    assert_eq!(outbox.page_did_become_ready(), Action::None);
    assert_eq!(outbox.post_frame(frame("a")).unwrap(), Action::Flush);
    assert_eq!(outbox.post_frame(frame("b")).unwrap(), Action::None);
    assert_eq!(outbox.post(json!("gap"), Scope::Document), Action::None);
    assert_eq!(outbox.post_frame(frame("c")).unwrap(), Action::None);
    assert_eq!(outbox.post_frame(frame("dd")).unwrap(), Action::None);
    assert_eq!(outbox.outstanding_frame_bytes(), 201);
    let first = outbox.next_message().unwrap();
    assert_eq!(first["payload"]["frames"], json!([frame("a"), frame("b")]));
    assert_eq!(outbox.outstanding_frame_bytes(), 201);
    assert!(outbox.next_message().is_none());
    assert_eq!(outbox.completed(0), Action::Flush);
    assert_eq!(outbox.next_message(), Some(json!("gap")));
    assert_eq!(outbox.completed(0), Action::Flush);
    assert_eq!(
        outbox.next_message().unwrap()["payload"]["frames"],
        json!([frame("c")])
    );
    assert_eq!(outbox.completed(0), Action::Flush);
    assert_eq!(
        outbox.next_message().unwrap()["payload"]["frames"],
        json!([frame("dd")])
    );
    assert_eq!(outbox.completed(0), Action::None);
}

#[test]
fn stale_ack_cannot_complete_new_generation_and_app_messages_replay_in_order() {
    let mut outbox = BridgeOutbox::default();
    assert_eq!(outbox.post(json!("first app"), Scope::App), Action::None);
    assert_eq!(outbox.page_did_become_ready(), Action::Flush);
    assert_eq!(outbox.next_message(), Some(json!("first app")));
    assert_eq!(
        outbox.post(json!("old reply"), Scope::Document),
        Action::None
    );
    assert_eq!(outbox.post(json!("second app"), Scope::App), Action::None);
    outbox.page_did_unload();
    assert_eq!(outbox.generation(), 1);
    assert_eq!(outbox.page_did_become_ready(), Action::Flush);
    assert_eq!(outbox.next_message(), Some(json!("first app")));
    assert_eq!(outbox.completed(0), Action::None);
    assert!(outbox.is_in_flight());
    assert_eq!(outbox.completed(1), Action::Flush);
    assert_eq!(outbox.next_message(), Some(json!("second app")));
    assert_eq!(outbox.completed(1), Action::None);
    assert_eq!(outbox.next_message(), None);
}

#[test]
fn keeps_latest_per_app_state_and_replays_it_before_pending_messages() {
    let mut outbox = BridgeOutbox::default();
    let state = |app_id, open| json!({"type":"event","event":"userApp.state","payload":{"appId": app_id, "open": open, "version":null}});
    assert_eq!(
        outbox.set_state(state("app-0000000001", true)),
        Action::None
    );
    assert_eq!(
        outbox.set_state(state("app-0000000002", true)),
        Action::None
    );
    assert_eq!(
        outbox.set_state(state("app-0000000001", false)),
        Action::None
    );
    assert_eq!(outbox.page_did_become_ready(), Action::Flush);
    assert_eq!(outbox.next_message(), Some(state("app-0000000001", false)));
    assert_eq!(outbox.completed(0), Action::Flush);
    assert_eq!(outbox.next_message(), Some(state("app-0000000002", true)));
    assert_eq!(outbox.completed(0), Action::None);
    assert_eq!(
        outbox.set_state(state("app-0000000002", true)),
        Action::None
    );
    outbox.page_did_unload();
    assert_eq!(outbox.page_did_become_ready(), Action::Flush);
    assert_eq!(outbox.next_message(), Some(state("app-0000000001", false)));
}

#[test]
fn one_oversized_frame_can_drain_and_pending_frames_can_be_discarded_selectively() {
    let mut outbox = BridgeOutbox::new(1);
    assert_eq!(outbox.page_did_become_ready(), Action::None);
    assert_eq!(outbox.post_frame(frame("large")).unwrap(), Action::Flush);
    assert_eq!(outbox.post_frame(frame("waiting")).unwrap(), Action::None);
    assert_eq!(outbox.post(json!("closed"), Scope::Document), Action::None);
    assert_eq!(
        outbox.next_message().unwrap()["payload"]["frames"],
        json!([frame("large")])
    );
    outbox.drop_pending_socket_data();
    assert_eq!(outbox.outstanding_frame_bytes(), 54);
    assert_eq!(outbox.completed(0), Action::Flush);
    assert_eq!(outbox.next_message(), Some(json!("closed")));
}

#[test]
fn defaults_split_frames_at_four_mib_and_preserve_an_exact_sixty_four_mib_frame() {
    let mut outbox = BridgeOutbox::default();
    assert_eq!(outbox.page_did_become_ready(), Action::None);
    let frame_bytes = 2 * 1024 * 1024;
    let data = "x".repeat(frame_bytes);
    let fits = frame(&data[..frame_bytes - 49]);
    assert_eq!(outbox.post_frame(fits.clone()).unwrap(), Action::Flush);
    assert_eq!(outbox.post_frame(fits).unwrap(), Action::None);
    let batch = outbox.next_message().unwrap();
    assert_eq!(batch["payload"]["frames"].as_array().unwrap().len(), 2);
    assert_eq!(outbox.completed(0), Action::None);

    assert_eq!(outbox.post_frame(frame(&data)).unwrap(), Action::Flush);
    assert_eq!(outbox.post_frame(frame(&data)).unwrap(), Action::None);
    let first = outbox.next_message().unwrap();
    assert_eq!(first["payload"]["frames"].as_array().unwrap().len(), 1);
    assert_eq!(outbox.completed(0), Action::Flush);
    let second = outbox.next_message().unwrap();
    assert_eq!(second["payload"]["frames"].as_array().unwrap().len(), 1);
    assert_eq!(outbox.completed(0), Action::None);

    let max = 64 * 1024 * 1024;
    assert_eq!(
        outbox
            .post_frame(json!({"socketId":"s","kind":"message","data":"x".repeat(max)}))
            .unwrap(),
        Action::Flush
    );
    let batch = outbox.next_message().unwrap();
    assert_eq!(batch["payload"]["frames"].as_array().unwrap().len(), 1);
    assert_eq!(
        batch["payload"]["frames"][0]["data"]
            .as_str()
            .unwrap()
            .len(),
        max
    );
    assert_eq!(outbox.outstanding_frame_bytes(), max + 49);
    assert!(outbox.post_frame(frame("x")).is_err());
    assert_eq!(outbox.completed(1), Action::None);
    assert_eq!(outbox.outstanding_frame_bytes(), max + 49);
    assert_eq!(outbox.completed(0), Action::None);
    assert_eq!(outbox.outstanding_frame_bytes(), 0);
}
