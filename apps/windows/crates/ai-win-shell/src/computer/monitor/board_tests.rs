use super::*;
use serde_json::json;

fn source(task: &str, run: &str, id: &str) -> Value {
    json!({"taskId":task,"runId":run,"sourceId":id,"label":id})
}

fn frame(id: &str, captured: OffsetDateTime) -> Value {
    json!({
        "sourceId": id, "state": "frame", "base64": "/9j/2Q==", "mime": "image/jpeg",
        "width": 1, "height": 1, "capturedAt": captured.format(&Rfc3339).unwrap()
    })
}

fn preview(board: &Board, serial: u64, locked: bool, now: Instant) -> Preview {
    let (_, mut tiles) = board.snapshot(serial, locked, now);
    assert_eq!(tiles.len(), 1);
    assert_eq!(tiles[0].label, "selected");
    tiles.remove(0).preview
}

fn expect_status(board: &Board, serial: u64, status: PreviewStatus) {
    assert!(
        matches!(preview(board, serial, false, Instant::now()), Preview::Status(s) if s == status)
    );
}

#[test]
fn tile_uses_the_five_monitor_states() {
    let mut board = Board::default();
    board.publish_sources(vec![source("task", "run", "selected")]);
    board.visible = true;
    expect_status(&board, 1, PreviewStatus::Starting);

    board.publish_frames(vec![frame("selected", OffsetDateTime::now_utc())], 1);
    assert!(matches!(
        preview(&board, 1, false, Instant::now()),
        Preview::Image { .. }
    ));
    assert!(matches!(
        preview(&board, 1, true, Instant::now()),
        Preview::Status(PreviewStatus::Locked)
    ));

    board.publish_frames(
        vec![json!({
            "sourceId": "selected", "state": "unavailable", "reason": "permission",
            "base64": "never draw this"
        })],
        1,
    );
    expect_status(&board, 1, PreviewStatus::Permission);

    board.publish_sources(vec![]);
    expect_status(&board, 1, PreviewStatus::Disconnected);
    assert!(!board.visible);
    assert!(board.sources.is_empty());
}

#[test]
fn stale_and_superseded_frames_cannot_draw() {
    let mut board = Board::default();
    board.publish_sources(vec![source("task", "run", "selected")]);
    board.visible = true;
    board.publish_frames(vec![frame("selected", OffsetDateTime::now_utc())], 1);
    let (revision, _) = board.snapshot(1, false, Instant::now());
    assert!(board.accepts_pixels(revision, 1));
    assert!(!board.accepts_pixels(revision, 2));
    assert!(matches!(
        preview(&board, 1, false, Instant::now() + FRAME_LIFETIME),
        Preview::Status(PreviewStatus::Paused)
    ));
    board.publish_frames(
        vec![frame(
            "selected",
            OffsetDateTime::now_utc() - FRAME_LIFETIME,
        )],
        1,
    );
    expect_status(&board, 1, PreviewStatus::Paused);
    assert!(!board.accepts_pixels(revision, 1));
}

#[test]
fn suspend_discards_pixels_and_close_removes_the_placeholder() {
    let mut board = Board::default();
    board.publish_sources(vec![source("task", "run", "selected")]);
    board.visible = true;
    board.publish_frames(vec![frame("selected", OffsetDateTime::now_utc())], 1);
    board.suspend(PreviewStatus::Locked);
    assert!(board.frames.is_empty());
    expect_status(&board, 2, PreviewStatus::Locked);
    assert!(PreviewStatus::Locked.title().contains("Windows"));
    assert!(PreviewStatus::Locked.detail().unwrap().contains("this PC"));

    board.publish_sources(vec![]);
    board.publish_frames(vec![frame("selected", OffsetDateTime::now_utc())], 1);
    expect_status(&board, 2, PreviewStatus::Locked);
    assert!(board.frames.is_empty());
    board.dismiss();
    assert!(!board.has_terminal());
    assert!(board.snapshot(2, false, Instant::now()).1.is_empty());
}

#[test]
fn current_task_and_source_binding_are_required() {
    let mut board = Board::default();
    board.publish_sources(vec![
        source("task", "run", "selected"),
        source("other", "run", "other source"),
    ]);
    board.visible = true;
    board.publish_frames(vec![frame("other source", OffsetDateTime::now_utc())], 1);
    expect_status(&board, 1, PreviewStatus::Starting);
    board.publish_frames(vec![frame("selected", OffsetDateTime::now_utc())], 1);
    let (revision, _) = board.snapshot(1, false, Instant::now());
    board.publish_sources(vec![source("task", "new run", "selected")]);
    expect_status(&board, 1, PreviewStatus::Starting);
    assert!(!board.accepts_pixels(revision, 1));
}

#[test]
fn changed_protection_invalidates_only_the_selected_shared_image_before_paint() {
    use std::sync::atomic::{AtomicBool, Ordering};
    let mut board = Board::default();
    board.publish_sources(vec![
        source("task", "run", "shared"),
        source("task", "run", "other"),
    ]);
    board.visible = true;
    let now = OffsetDateTime::now_utc();
    board.publish_frames(vec![frame("shared", now), frame("other", now)], 7);
    let current = Arc::new(AtomicBool::new(true));
    let reader = current.clone();
    board.guard_sources(
        |id| id == "shared",
        Arc::new(move || reader.load(Ordering::Acquire)),
    );
    let before = board.paint_key(7, Instant::now());
    let (_, held) = board.snapshot(7, false, Instant::now());
    current.store(false, Ordering::Release);
    assert_ne!(board.paint_key(7, Instant::now()), before);
    assert!(matches!(&held[0].preview, Preview::Image {guard: Some(check), ..} if !check()));
    let (_, after) = board.snapshot(7, false, Instant::now());
    assert!(matches!(
        after[0].preview,
        Preview::Status(PreviewStatus::Paused)
    ));
    assert!(matches!(after[1].preview, Preview::Image { .. }));
}
