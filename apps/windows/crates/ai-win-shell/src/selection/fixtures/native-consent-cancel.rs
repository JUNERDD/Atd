//! Run only on a disposable interactive Windows desktop. The dialog and owner are synthetic.
use super::super::super::native_consent;
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};
use windows::{
    Win32::{Foundation::HWND, UI::WindowsAndMessaging::*},
    core::{HSTRING, w},
};

#[test]
#[ignore = "opens and revokes a synthetic native prompt on an interactive Windows desktop"]
fn revoking_a_live_yes_no_prompt_closes_it_without_user_input() {
    // SAFETY: The test owns this top-level window and pumps its messages on this thread.
    let owner = unsafe {
        CreateWindowExW(
            WINDOW_EX_STYLE(0),
            w!("STATIC"),
            w!("Atd consent fixture"),
            WS_OVERLAPPEDWINDOW,
            0,
            0,
            320,
            100,
            None,
            None,
            None,
            None,
        )
    }
    .unwrap();
    let _destroy = Window(owner);
    let addr = owner.0 as usize;
    let active = Arc::new(AtomicBool::new(true));
    let gate = active.clone();
    let (send, result) = mpsc::channel();
    let title = "Atd synthetic consent cancellation";
    let worker = thread::spawn(move || {
        let approved = native_consent::confirm(
            HWND(addr as *mut _),
            title,
            "Synthetic text only.",
            Arc::new(move || gate.load(Ordering::Acquire)),
        );
        let _ = send.send(approved);
    });
    let limit = Instant::now() + Duration::from_secs(5);
    loop {
        pump();
        // SAFETY: Identify only the owned fixture's modal with this unique test title.
        if let Ok(dialog) = unsafe { FindWindowW(w!("#32770"), &HSTRING::from(title)) }
            // SAFETY: Compare the system-reported owner of the matched test dialog.
            && unsafe { GetWindow(dialog, GW_OWNER) }.ok() == Some(owner)
        {
            break;
        }
        assert!(Instant::now() < limit, "fixture dialog never opened");
        thread::sleep(Duration::from_millis(8));
    }
    active.store(false, Ordering::Release);
    let until = Instant::now() + Duration::from_secs(3);
    loop {
        pump();
        if let Ok(answer) = result.try_recv() {
            assert!(!answer);
            break;
        }
        assert!(
            Instant::now() < until,
            "revoked native dialog required manual input"
        );
        thread::sleep(Duration::from_millis(8));
    }
    worker.join().unwrap();
}
fn pump() {
    let mut message = MSG::default();
    // SAFETY: Dispatch only the fixture thread's normal Win32 messages.
    unsafe {
        while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    }
}
struct Window(HWND);
impl Drop for Window {
    fn drop(&mut self) {
        // SAFETY: This fixture created the HWND on this thread.
        let _ = unsafe { DestroyWindow(self.0) };
    }
}
