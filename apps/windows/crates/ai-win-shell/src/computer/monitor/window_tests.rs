use super::super::imaging;
use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use windows::Win32::System::Com::*;

fn selected() -> Value {
    json!({"sourceId":"fixture","label":"Fixture","taskId":"task","runId":"run"})
}

fn current_frame(age_seconds: i64) -> Value {
    let bgra: Vec<_> = [25, 25, 245, 255].repeat(64 * 64);
    let jpeg = imaging::jpeg(64, 64, &bgra).unwrap();
    let captured = OffsetDateTime::now_utc() - time::Duration::seconds(age_seconds);
    json!({
      "sourceId":"fixture","mime":"image/jpeg","state":"frame","width":64,"height":64,
      "capturedAt":captured.format(&Rfc3339).unwrap(), "base64":STANDARD.encode(jpeg)
    })
}

fn color(hwnd: HWND) -> u32 {
    // SAFETY: handoff stays on the fixture's STA, and the client DC is paired.
    unsafe {
        let mut bounds = RECT::default();
        GetClientRect(hwnd, &mut bounds).unwrap();
        let dc = GetDC(Some(hwnd));
        assert!(!dc.is_invalid());
        let pixel = GetPixel(dc, bounds.right / 2, bounds.bottom / 3).0;
        ReleaseDC(Some(hwnd), dc);
        assert_ne!(
            pixel,
            u32::MAX,
            "keep the monitor visible on the fixture desktop"
        );
        pixel
    }
}

fn red(pixel: u32) -> bool {
    pixel & 0xff > 180 && pixel >> 8 & 0xff < 100 && pixel >> 16 & 0xff < 100
}

#[test]
#[ignore = "requires an unlocked interactive Windows desktop"]
fn repaint_clears_pixels_across_monitor_lifecycle() {
    // SAFETY: the fixture owns the apartment until the native monitor has been destroyed.
    unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }
        .ok()
        .unwrap();
    struct Com;
    impl Drop for Com {
        fn drop(&mut self) {
            // SAFETY: matches the successful COM initialization on this thread.
            unsafe { CoUninitialize() }
        }
    }
    let _com = Com;
    let board: Live = Default::default();
    let serial = Arc::new(AtomicU64::new(1));
    let monitor = Monitor::new(board.clone(), serial.clone());
    board.lock().unwrap().publish_sources(vec![selected()]);
    assert!(monitor.show("task", true));
    let hwnd = monitor.0.hwnd.get();
    assert!(!red(color(hwnd)));

    board
        .lock()
        .unwrap()
        .publish_frames(vec![current_frame(0)], 1);
    monitor.update();
    assert!(red(color(hwnd)));

    board
        .lock()
        .unwrap()
        .publish_frames(vec![current_frame(4)], 1);
    monitor.update();
    assert!(!red(color(hwnd)), "an expired frame must be replaced");

    board
        .lock()
        .unwrap()
        .publish_frames(vec![current_frame(0)], 1);
    monitor.update();
    assert!(red(color(hwnd)));

    // SAFETY: inject a WTS notification into this test-owned HWND; no system session changes.
    unsafe {
        SendMessageW(
            hwnd,
            WM_WTSSESSION_CHANGE,
            Some(WPARAM(WTS_SESSION_LOCK as usize)),
            Some(LPARAM(0)),
        );
    }
    assert_eq!(serial.load(Ordering::Acquire), 2);
    assert!(
        !red(color(hwnd)),
        "the lock handler must blank previous pixels"
    );
    assert!(board.lock().unwrap().has_terminal());

    // SAFETY: send Esc to this STA-owned window; production delivers it through the same WndProc.
    unsafe {
        SendMessageW(hwnd, WM_KEYDOWN, Some(WPARAM(27)), Some(LPARAM(0)));
        assert!(!IsWindowVisible(hwnd).as_bool());
    }
    monitor.update();
    assert!(!board.lock().unwrap().has_terminal());
    // SAFETY: re-expose the same test HWND only to verify its client pixels cannot be resurrected.
    unsafe {
        let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
    }
    repaint(hwnd);
    assert!(!red(color(hwnd)));
}
