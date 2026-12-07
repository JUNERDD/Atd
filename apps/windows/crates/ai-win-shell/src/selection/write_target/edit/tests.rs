use super::{
    super::{PreparedText, position::Observation},
    *,
};
use windows::{
    Win32::UI::{
        Controls::EM_SETSEL,
        WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, ES_AUTOHSCROLL, ES_AUTOVSCROLL, GetWindowTextW,
            SendMessageW, WINDOW_EX_STYLE, WINDOW_STYLE, WS_POPUP,
        },
    },
    core::w,
};

struct Fixture(HWND);

impl Fixture {
    fn open(multiline: bool) -> Self {
        let styles = ES_AUTOHSCROLL
            | if multiline {
                ES_MULTILINE | ES_AUTOVSCROLL
            } else {
                0
            };
        // SAFETY: A private, hidden Windows Edit control containing only the fixture text.
        Self(
            unsafe {
                CreateWindowExW(
                    WINDOW_EX_STYLE::default(),
                    w!("Edit"),
                    w!("A旧Z"),
                    WS_POPUP | WINDOW_STYLE(styles as u32),
                    0,
                    0,
                    80,
                    24,
                    None,
                    None,
                    None,
                    None,
                )
            }
            .unwrap(),
        )
    }

    fn select(&self, start: usize, end: isize) {
        // SAFETY: The test owns this Edit on the current thread and sends only numeric offsets.
        unsafe { SendMessageW(self.0, EM_SETSEL, Some(WPARAM(start)), Some(LPARAM(end))) };
    }

    fn text(&self) -> String {
        let mut data = [0u16; 512];
        // SAFETY: The test only reads its own synthetic Edit into an initialized fixed buffer.
        let length = unsafe { GetWindowTextW(self.0, &mut data) } as usize;
        String::from_utf16(&data[..length]).unwrap()
    }

    fn read(&self) -> Position {
        read_position(|message| native_message(self.0, message, 25)).unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        // SAFETY: The fixture owns the HWND and destroys it on the thread that created it.
        let _ = unsafe { DestroyWindow(self.0) };
    }
}

#[test]
#[ignore = "requires a native Windows window station"]
fn native_edit_fixture_observes_only_actual_edit_progress() {
    let edit = Fixture::open(false);
    edit.select(1, 2);
    let before = edit.read();
    assert_eq!(before, Position::new(1, 2, 3).unwrap());
    let expected = before.replaced(3).unwrap();
    assert_eq!(before.observe(expected, edit.read()), Observation::Waiting);

    edit.select(0, 0);
    assert_eq!(before.observe(expected, edit.read()), Observation::Changed);
    edit.select(1, 2);

    assert!(replace_text(edit.0, &payload("中𐐷"), 100));
    assert_eq!(edit.read(), Position::new(4, 4, 5).unwrap());
    assert_eq!(
        before.observe(expected, edit.read()),
        Observation::Candidate
    );
}

fn payload(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

#[test]
#[ignore = "requires a native Windows window station"]
fn native_edit_fixture_applies_multiline_normalized_utf16_blocks() {
    let edit = Fixture::open(true);
    edit.select(1, 2);
    let before = edit.read();
    let (style, _) = inspect(edit.0, std::process::id()).unwrap();
    let limit = native_message(edit.0, EM_GETLIMITTEXT, 50).unwrap();
    let profile = read_profile(style, limit).unwrap();
    assert!(profile.multiline);
    let source = format!("{}\n😀\r中\r\n{}", "a".repeat(40), "z".repeat(64));
    let plan = PreparedText::new(&source, profile, before).unwrap();
    let mut expected = before;
    let chunks = plan.chunks(true);
    assert!(chunks.len() > 1);
    for part in &chunks {
        assert!(replace_text(edit.0, &payload(part), 100));
        expected = expected
            .replaced(part.encode_utf16().count() as u32)
            .unwrap();
        assert_eq!(edit.read(), expected);
    }
    assert_eq!(
        edit.text(),
        format!("A{}\r\n😀\r\n中\r\n{}Z", "a".repeat(40), "z".repeat(64))
    );
}

#[test]
#[ignore = "requires a native Windows window station"]
fn native_edit_fixture_refuses_whole_single_line_without_mutating_selection() {
    let edit = Fixture::open(false);
    edit.select(1, 2);
    let before = edit.read();
    let (style, _) = inspect(edit.0, std::process::id()).unwrap();
    let limit = native_message(edit.0, EM_GETLIMITTEXT, 50).unwrap();
    let profile = read_profile(style, limit).unwrap();
    assert!(!profile.multiline);
    let source = format!("{}\n{}", "a".repeat(40), "z".repeat(64));
    assert!(matches!(
        PreparedText::new(&source, profile, before),
        Err(Failure::Unavailable)
    ));
    assert_eq!(edit.read(), before);
    assert_eq!(edit.text(), "A旧Z");
}

mod delayed;
