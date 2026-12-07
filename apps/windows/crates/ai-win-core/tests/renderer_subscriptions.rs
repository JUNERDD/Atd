use ai_win_core::relay::ws_filter::allowed_text;
#[test]
fn agent_stream_client_subscriptions_pass_the_renderer_gate() {
    let frames: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("../../../test/stream-subscriptions.json")).unwrap();
    assert_eq!(frames.len(), 3);
    for frame in frames {
        assert!(allowed_text(&frame.to_string()));
    }
}
