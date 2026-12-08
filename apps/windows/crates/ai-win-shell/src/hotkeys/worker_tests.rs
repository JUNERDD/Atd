use super::{super::low_level_hook::Observed, *};
use ai_win_core::hotkeys::{Accelerator, MOD_ALT, MOD_CONTROL, MOD_SHIFT};
use serde_json::json;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    HOT_KEY_MODIFIERS, MOD_NOREPEAT, RegisterHotKey, UnregisterHotKey,
};

#[test]
#[ignore = "requires a real, unlocked Windows desktop"]
fn native_shortcut_registration_suspends_resumes_and_ignores_unobserved_messages() {
    let worker = Worker::start(Arc::new(|| {})).expect("Windows hook worker");
    assert!(
        worker.available(),
        "keyboard, mouse and foreground hooks are active"
    );
    let list = vec![Registration {
        id: "testShortcut".into(),
        accelerator: Accelerator::parse("Control+Alt+Shift+F24"),
        available: true,
    }];
    let registration = |worker: &Worker| {
        worker
            .send(Command::Replace(list.clone()))
            .unwrap()
            .unwrap()
    };
    let expected = json!({"results":[{"id":"testShortcut","registered":true}]});
    assert_eq!(registration(&worker), expected);

    let mask = MOD_CONTROL | MOD_ALT | MOD_SHIFT;
    let packed_chord = (0x87 << 16) | isize::from(mask);
    // SAFETY: These are pointer-free messages addressed to this test's private worker queue.
    unsafe {
        PostThreadMessageW(worker.thread, WM_HOTKEY, WPARAM(1), LPARAM(packed_chord)).unwrap();
    }
    assert_eq!(registration(&worker), expected);
    assert!(
        worker.take_ready().is_none(),
        "WM_HOTKEY alone does not authorize a launch"
    );

    let eligible = worker.live.epoch.load(Ordering::Acquire);
    // SAFETY: This reads the same clock as a native registered shortcut observation.
    let at = unsafe { windows::Win32::System::SystemInformation::GetTickCount() };
    let stale = Wait::start(
        Observed {
            id: 1,
            chord: None,
            tap: None,
            hwnd: super::super::keyboard_handoff::foreground(),
            at,
            epoch: eligible,
        },
        false,
    )
    .expect("The interactive desktop has a foreground window")
    .ready("testShortcut".into());
    worker.send(Command::Pause(true)).unwrap();
    let suspended = worker.live.epoch.load(Ordering::Acquire);
    assert_ne!(
        suspended, eligible,
        "A queued ready action loses its epoch on suspend"
    );
    assert_eq!(
        registration(&worker),
        json!({"results":[{"id":"testShortcut","registered":false,"reason":"unavailable"}]})
    );
    // SAFETY: This test initializes and owns the competing thread registration. It is released
    // before resuming the worker and touches no interactive application or user data.
    let competing_registration = || unsafe {
        let _ = PeekMessageW(&mut MSG::default(), None, 0, 0, PM_NOREMOVE);
        RegisterHotKey(
            None,
            1,
            HOT_KEY_MODIFIERS(u32::from(mask)) | MOD_NOREPEAT,
            0x87,
        )
        .unwrap();
        UnregisterHotKey(None, 1).unwrap();
    };
    competing_registration();
    worker.send(Command::Pause(false)).unwrap();
    assert_ne!(worker.live.epoch.load(Ordering::Acquire), suspended);
    assert_ne!(worker.live.epoch.load(Ordering::Acquire), eligible);
    assert!(
        !worker.current(&stale),
        "An action prepared before recording cannot fire after it ends."
    );
    assert_eq!(registration(&worker), expected);
    drop(worker);
    competing_registration();
}
