use super::*;
use std::cell::Cell;
use windows::{Win32::UI::Input::KeyboardAndMouse::GetActiveWindow, core::w};

struct Owner(HWND);

impl Owner {
    fn new() -> Self {
        // SAFETY: Create a hidden, synthetic STA owner, with no association to product data.
        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_TOOLWINDOW,
                w!("STATIC"),
                w!("Capture recovery fixture"),
                WS_OVERLAPPED,
                0,
                0,
                320,
                160,
                None,
                None,
                None,
                None,
            )
        }
        .unwrap();
        Self(hwnd)
    }
}

impl Drop for Owner {
    fn drop(&mut self) {
        // SAFETY: The same test STA still owns this exact HWND.
        let _ = unsafe { DestroyWindow(self.0) };
    }
}

#[test]
#[ignore = "requires an unlocked Windows desktop with a functioning window manager"]
fn native_recovery_offer_accepts_only_explicit_actions() {
    let _sta = crate::app::platform::Apartment::open().unwrap();
    let owner = Owner::new();
    let actions = [
        (Action::Discard, "Discard"),
        (Action::Save, "Save as…"),
        (Action::Retry, "Retry"),
    ];
    for (index, (expected, _)) in actions.iter().enumerate() {
        let checks = Cell::new(0);
        let pressed = Cell::new(false);
        let trigger = || {
            checks.set(checks.get() + 1);
            if checks.get() >= 3 && !pressed.get() {
                // SAFETY: Inject a button notification only to the visible dialog whose
                // current owner is the hidden fixture HWND on this STA. No system input.
                unsafe {
                    let hwnd = GetActiveWindow();
                    if !hwnd.is_invalid() && GetWindow(hwnd, GW_OWNER).ok() == Some(owner.0) {
                        PostMessageW(
                            Some(hwnd),
                            WM_COMMAND,
                            WPARAM(FIRST_ACTION + index),
                            LPARAM(0),
                        )
                        .unwrap();
                        pressed.set(true);
                    }
                }
            }
            checks.get() >= 20
        };
        let selected = choose(
            owner.0,
            "Capture fixture",
            "Choose a recovery action.",
            &actions,
            &trigger,
        );
        assert!(
            pressed.get(),
            "standard native prompt did not become interactive"
        );
        assert_eq!(selected, Ok(Some(*expected)));
    }
}

#[test]
#[ignore = "requires an unlocked Windows desktop with a functioning window manager"]
fn native_recovery_dialogs_close_on_revoke() {
    let _sta = crate::app::platform::Apartment::open().unwrap();
    let owner = Owner::new();
    let checks = Cell::new(0);
    let revoke = || {
        checks.set(checks.get() + 1);
        checks.get() >= 3
    };
    let choice = choose(
        owner.0,
        "Capture fixture",
        "No real content.",
        &[(Action::Discard, "Discard")],
        &revoke,
    );
    assert_eq!(choice, Ok(None));
    assert!(
        checks.get() >= 3,
        "revoke should occur inside the modal loop"
    );
    checks.set(0);
    assert!(
        save::choose(owner.0, "Fixture.png", "png", &revoke)
            .unwrap()
            .is_none()
    );
    assert!(
        checks.get() >= 3,
        "the native save dialog should poll revocation"
    );
}
