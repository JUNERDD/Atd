use super::*;

#[test]
fn selected_capture_folder_grants_actual_local_create_permission() {
    let temporary = tempfile::tempdir().unwrap();
    let selected = temporary.path().join("confirmed");
    std::fs::create_dir(&selected).unwrap();
    let guard = WritableFolder::open(selected.clone()).unwrap();
    assert!(guard.current());
    assert_eq!(guard.path(), selected);
    let output = selected.join("fixture.png");
    std::fs::write(&output, b"synthetic screenshot").unwrap();
    assert!(WritableFolder::open(output).is_err());
    assert!(WritableFolder::open(PathBuf::from("relative")).is_err());
}

#[test]
#[ignore = "requires an unlocked interactive Windows desktop"]
fn native_save_location_picker_cancels_while_owner_sta_pumps() {
    use crate::app::platform::Apartment;
    use std::{
        sync::{
            Arc,
            atomic::{AtomicBool, AtomicUsize, Ordering},
            mpsc,
        },
        time::{Duration, Instant},
    };
    use windows::{Win32::UI::WindowsAndMessaging::*, core::w};

    struct TestWindow(HWND);
    impl Drop for TestWindow {
        fn drop(&mut self) {
            // SAFETY: The test STA owns this synthetic window.
            let _ = unsafe { DestroyWindow(self.0) };
        }
    }

    let _sta = Apartment::open().unwrap();
    // SAFETY: Create a synthetic hidden native dialog owner with an identity marker.
    let owner = unsafe {
        let hwnd = CreateWindowExW(
            WS_EX_TOOLWINDOW,
            w!("STATIC"),
            w!("Save location fixture"),
            WS_OVERLAPPED,
            0,
            0,
            320,
            220,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, 1);
        TestWindow(hwnd)
    };
    let identified = FolderOwner::new(owner.0).unwrap();
    let active = Arc::new(AtomicBool::new(true));
    let checks = Arc::new(AtomicUsize::new(0));
    let (answer, completed) = mpsc::channel();
    let worker = {
        let active = active.clone();
        let checks = checks.clone();
        std::thread::spawn(move || {
            let _sta = Apartment::open().unwrap();
            let result = choose_folder(identified, &|| {
                checks.fetch_add(1, Ordering::AcqRel);
                !active.load(Ordering::Acquire)
            });
            answer.send(result).unwrap();
        })
    };
    let deadline = Instant::now() + Duration::from_secs(10);
    let outcome = loop {
        let mut message = MSG::default();
        // SAFETY: The fixture dispatches its owner STA's real queue while the other STA
        // presents and retires the standard dialog.
        unsafe {
            while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&message);
                DispatchMessageW(&message);
            }
        }
        if let Ok(outcome) = completed.try_recv() {
            break outcome;
        }
        if checks.load(Ordering::Acquire) >= 3 {
            active.store(false, Ordering::Release);
        }
        if Instant::now() >= deadline {
            active.store(false, Ordering::Release);
            panic!("The live worker dialog did not close after cancellation.");
        }
        std::thread::sleep(Duration::from_millis(5));
    };
    assert!(checks.load(Ordering::Acquire) >= 3);
    assert!(outcome.unwrap().is_none());
    worker.join().unwrap();
}
