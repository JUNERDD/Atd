use super::*;
use windows::Win32::Foundation::{LPARAM, WPARAM};

#[test]
#[ignore = "requires a native interactive Windows desktop and compositor"]
fn native_editor_confirms_supplied_pixels_and_tears_down_on_close() {
    let fixture = Fixture::new();
    let preview = || Pixels {
        width: 64,
        height: 48,
        bgra: vec![155; 64 * 48 * 4],
    };
    let mut editor = Editor::open(fixture.0, preview(), Locale::English, false).unwrap();
    let hwnd = editor.window.hwnd;
    // SAFETY: The fixture sends a standard button activation only to its local Done HWND.
    unsafe {
        let done = GetDlgItem(Some(hwnd), 116).unwrap();
        SendMessageW(done, BM_CLICK, Some(WPARAM(0)), Some(LPARAM(0)));
    }
    let Some(EditOutcome::Saved(output)) = editor.poll().unwrap() else {
        panic!("The native Done control did not hand back the image");
    };
    assert_eq!((output.width, output.height), (64, 48));
    assert_eq!(output.bgra, preview().bgra);
    // SAFETY: Observe the already closed HWND without dereferencing memory.
    assert!(!unsafe { IsWindow(Some(hwnd)) }.as_bool());
    drop(editor);

    let mut editor = Editor::open(fixture.0, preview(), Locale::SimplifiedChinese, false).unwrap();
    let hwnd = editor.window.hwnd;
    // SAFETY: Post close to the fixture's own window. This performs no capture or external I/O.
    unsafe {
        SendMessageW(hwnd, WM_CLOSE, None, None);
    }
    assert!(matches!(
        editor.poll().unwrap(),
        Some(EditOutcome::Cancelled)
    ));
    // SAFETY: The window manager treats a destroyed HWND as invalid.
    assert!(!unsafe { IsWindow(Some(hwnd)) }.as_bool());
}

struct Fixture(HWND);
impl Fixture {
    fn new() -> Self {
        // SAFETY: The fixture owns this independent native window until test teardown.
        Self(
            unsafe {
                CreateWindowExW(
                    WINDOW_EX_STYLE::default(),
                    w!("STATIC"),
                    w!("Editor fixture"),
                    WS_OVERLAPPEDWINDOW,
                    0,
                    0,
                    280,
                    180,
                    None,
                    None,
                    None,
                    None,
                )
            }
            .unwrap(),
        )
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        // SAFETY: This fixture's HWND belongs to the current test thread.
        let _ = unsafe { DestroyWindow(self.0) };
    }
}

#[test]
#[ignore = "requires a native interactive Windows desktop and compositor"]
fn native_editor_command_cannot_bypass_known_sensitive_data_by_switching_tools() {
    let fixture = Fixture::new();
    let pixels = Pixels {
        width: 64,
        height: 48,
        bgra: vec![155; 64 * 48 * 4],
    };
    let editor = Editor::open(fixture.0, pixels, Locale::English, false).unwrap();
    let hwnd = editor.window.hwnd;
    let detected = Region::new(Point { x: 6, y: 5 }, Point { x: 18, y: 19 });
    editor.remote_actions(true, true);
    assert!(editor.export_for_command().is_ok());

    {
        let mut data = editor.state.data.borrow_mut();
        let version = data.history.review.start_scan();
        data.history
            .review
            .finish_scan(version, true, vec![detected]);
    }
    editor.state.action(Action::Tool(Tool::Pen), hwnd).unwrap();
    {
        let mut data = editor.state.data.borrow_mut();
        // A failed scan starts a review and provides no accepted result.
        data.history.review.start_scan();
    }
    assert!(
        editor
            .state
            .action(Action::RunCommand, hwnd)
            .unwrap()
            .is_none()
    );
    assert!(editor.export_for_command().is_err());
    {
        let mut data = editor.state.data.borrow_mut();
        data.history.flatten_sensitive(vec![detected]).unwrap();
        let version = data.history.review.start_scan();
        data.history.review.finish_scan(version, true, vec![]);
    }
    assert!(matches!(
        editor.state.action(Action::RunCommand, hwnd).unwrap(),
        Some(EditOutcome::PickCaptureCommand)
    ));
    let (image, _) = editor.export_for_command().unwrap();
    let shade = image.bgra[(5 * 64 + 6) * 4];
    assert!(shade == 34 || shade == 46);
}

#[test]
#[ignore = "requires a native interactive Windows desktop and compositor"]
fn native_image_only_editor_keeps_local_selection_without_dispatching_remote_actions() {
    let fixture = Fixture::new();
    let pixels = || Pixels {
        width: 64,
        height: 48,
        bgra: vec![155; 64 * 48 * 4],
    };
    let mut editor = Editor::open(fixture.0, pixels(), Locale::English, false).unwrap();
    let hwnd = editor.window.hwnd;
    let range = Region::new(Point { x: 6, y: 5 }, Point { x: 18, y: 19 });
    {
        let mut data = editor.state.data.borrow_mut();
        data.selection
            .fixture_selection(pixels(), range, "synthetic local OCR text");
        assert_eq!(
            data.selection.selection(data.history.crop()).unwrap().1,
            "synthetic local OCR text",
        );
    }
    editor.state.layout(hwnd);
    let button = editor
        .state
        .controls
        .borrow()
        .as_ref()
        .unwrap()
        .fixture_button(Action::UseText)
        .unwrap();
    // SAFETY: Check and activate our fixture's child HWND only. No network or user input.
    unsafe {
        assert!(!IsWindowVisible(button).as_bool());
        SendMessageW(button, BM_CLICK, Some(WPARAM(0)), Some(LPARAM(0)));
    }
    assert!(editor.poll().unwrap().is_none());
    assert!(editor.take_text_intent().is_none());
    // A direct WM_COMMAND-equivalent dispatch must also fail even with usable selected text.
    assert!(
        editor
            .state
            .action(Action::UseText, hwnd)
            .unwrap()
            .is_none()
    );
    assert!(editor.take_text_intent().is_none());
    editor.remote_actions(true, false);
    // SAFETY: Enable through the real controller, then activate its previously blocked action.
    unsafe {
        assert!(IsWindowVisible(button).as_bool());
        SendMessageW(button, BM_CLICK, Some(WPARAM(0)), Some(LPARAM(0)));
    }
    assert!(editor.poll().unwrap().is_none());
    assert!(
        matches!(editor.take_text_intent(), Some(TextIntent::Run { selection, .. }) if selection == "synthetic local OCR text")
    );
}

#[test]
#[ignore = "requires a native interactive Windows desktop and compositor"]
fn native_sensitive_preview_pending_blocks_done_pin_and_command_until_cancelled() {
    check_scan_outputs(Action::PreviewSensitive);
}

#[test]
#[ignore = "requires a native interactive Windows desktop and compositor"]
fn native_ordinary_ocr_blocks_done_pin_enter_and_command_until_resolved() {
    check_scan_outputs(Action::Ocr);
}

fn check_scan_outputs(start: Action) {
    let fixture = Fixture::new();
    let pixels = Pixels {
        width: 64,
        height: 48,
        bgra: vec![155; 64 * 48 * 4],
    };
    let mut editor = Editor::open(fixture.0, pixels, Locale::English, false).unwrap();
    let hwnd = editor.window.hwnd;
    editor.remote_actions(false, true);
    editor.state.action(start, hwnd).unwrap();
    for action in [Action::Save, Action::Pin, Action::RunCommand] {
        assert!(editor.state.action(action, hwnd).unwrap().is_none());
    }
    assert!(editor.take_pin().is_none());
    assert!(editor.export_for_command().is_err());
    // Switch tools before polling so no machine-specific OCR engine can resolve the scan.
    editor.state.action(Action::Tool(Tool::Crop), hwnd).unwrap();
    // SAFETY: Send Enter only to this test-owned screenshot editor. The real window procedure
    // queues Save; poll must consume it without returning pixels.
    unsafe { SendMessageW(hwnd, WM_KEYDOWN, Some(WPARAM(0x0d)), None) };
    assert_eq!(editor.state.actions.borrow().front(), Some(&Action::Save));
    assert!(editor.poll().unwrap().is_none());
    assert!(editor.state.action(Action::Save, hwnd).unwrap().is_none());
    editor.state.action(Action::CancelSensitive, hwnd).unwrap();
    assert!(matches!(
        editor.state.action(Action::Save, hwnd).unwrap(),
        Some(EditOutcome::Saved(_))
    ));

    let detected = Region::new(Point { x: 2, y: 2 }, Point { x: 6, y: 7 });
    for findings in [vec![], vec![detected]] {
        let mut data = editor.state.data.borrow_mut();
        let version = data.history.review.start_scan();
        let complete = !findings.is_empty();
        data.history.review.finish_scan(version, complete, findings);
        drop(data);
        if complete {
            editor.state.action(Action::CancelSensitive, hwnd).unwrap();
        }
        for action in [Action::Save, Action::Pin, Action::RunCommand] {
            assert!(editor.state.action(action, hwnd).unwrap().is_none());
        }
        assert!(editor.take_pin().is_none());
        assert!(editor.export_for_command().is_err());
        // SAFETY: Only the fixture-owned HWND processes this synthetic Enter key.
        unsafe { SendMessageW(hwnd, WM_KEYDOWN, Some(WPARAM(0x0d)), None) };
        assert!(editor.poll().unwrap().is_none());
    }
}

#[test]
#[ignore = "requires an interactive Windows desktop and compositor"]
fn native_long_capture_preserves_review_through_the_stitched_editor() {
    use windows::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled;

    let owner = Fixture::new();
    let pixels = |shade| Pixels {
        width: 64,
        height: 48,
        bgra: vec![shade; 64 * 48 * 4],
    };
    for start in [None, Some(Action::Ocr), Some(Action::PreviewSensitive)] {
        let mut initial = Editor::open(owner.0, pixels(21), Locale::English, true).unwrap();
        let hwnd = initial.window.hwnd;
        let button = initial
            .state
            .controls
            .borrow()
            .as_ref()
            .unwrap()
            .fixture_button(Action::Long)
            .unwrap();
        if let Some(action) = start {
            initial.state.action(action, hwnd).unwrap();
            // SAFETY: Query only the button in this fixture's original editor.
            assert!(!unsafe { IsWindowEnabled(button) }.as_bool());
            assert!(initial.state.action(Action::Long, hwnd).unwrap().is_none());
            initial.state.action(Action::CancelSensitive, hwnd).unwrap();
            if action == Action::PreviewSensitive {
                // Feed a completed clean result to the production review to make rescan deterministic.
                let mut data = initial.state.data.borrow_mut();
                let version = data.history.review.start_scan();
                data.history.review.finish_scan(version, true, Vec::new());
            }
        }
        initial.state.layout(hwnd);
        // SAFETY: Activate the real Long button in the fixture's own window.
        unsafe { SendMessageW(button, BM_CLICK, None, None) };
        let Some(EditOutcome::Long(policy)) = initial.poll().unwrap() else {
            panic!("Long did not enter the scrolling stage");
        };
        let result = Editor::open_scrolled(owner.0, pixels(75), Locale::English, policy).unwrap();
        result.remote_actions(true, true);
        let saved = result
            .state
            .action(Action::Save, result.window.hwnd)
            .unwrap();
        match start {
            None => {
                assert!(matches!(saved, Some(EditOutcome::Saved(_))));
                assert!(result.export_for_command().is_ok());
            }
            Some(Action::Ocr) => {
                assert!(matches!(saved, Some(EditOutcome::Saved(_))));
                assert!(result.export_for_command().is_err());
            }
            Some(Action::PreviewSensitive) => {
                assert!(saved.is_none());
                assert!(result.export_for_command().is_err());
            }
            _ => unreachable!(),
        }
    }
}
