use super::worker::Gate;
use crate::capabilities::actions;
use std::{
    cell::RefCell,
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::{HWND, LPARAM, WPARAM},
    System::Threading::GetCurrentThreadId,
    UI::WindowsAndMessaging::*,
};

struct Dialog {
    owner: HWND,
    timer: usize,
    active: Gate,
    deadline: Instant,
}
thread_local! { static DIALOG: RefCell<Option<Dialog>> = const { RefCell::new(None) }; }

pub(super) fn confirm(owner: HWND, title: &str, message: &str, active: Gate) -> bool {
    if !active() || DIALOG.with(|slot| slot.borrow().is_some()) {
        return false;
    }
    // SAFETY: The modal loop and its cancellation timer run on the same dedicated prompt thread.
    let timer = unsafe { SetTimer(None, 0, 80, Some(cancel_dialog)) };
    if timer == 0 {
        return false;
    }
    let deadline = Instant::now() + Duration::from_secs(120);
    DIALOG.with(|slot| {
        slot.replace(Some(Dialog {
            owner,
            timer,
            active: active.clone(),
            deadline,
        }))
    });
    let result = actions::confirm(owner, title, message);
    DIALOG.with(|slot| slot.borrow_mut().take());
    // SAFETY: This function owns exactly the timer it created on this prompt thread.
    let _ = unsafe { KillTimer(None, timer) };
    result && active() && Instant::now() < deadline
}

unsafe extern "system" fn cancel_dialog(_: HWND, _: u32, timer: usize, _: u32) {
    let owner = DIALOG.with(|slot| {
        let guard = slot.try_borrow().ok()?;
        let dialog = guard.as_ref()?;
        (dialog.timer == timer && (!(dialog.active)() || Instant::now() >= dialog.deadline))
            .then_some(dialog.owner)
    });
    let Some(owner) = owner else {
        return;
    };
    // SAFETY: Close only this thread’s current MessageBox popup owned by the original window.
    unsafe {
        let window = GetLastActivePopup(owner);
        if window == owner
            || GetWindow(window, GW_OWNER).ok() != Some(owner)
            || GetWindowThreadProcessId(window, None) != GetCurrentThreadId()
        {
            return;
        }
        let mut name = [0u16; 8];
        if GetClassNameW(window, &mut name) == 6 && name[..6] == [35, 51, 50, 55, 55, 48] {
            // The system may disable Close on a Yes/No prompt. Select the negative response
            // on this thread's verified dialog, as if its own No button had been clicked.
            if let Ok(no) = GetDlgItem(Some(window), IDNO.0) {
                let _ = PostMessageW(
                    Some(window),
                    WM_COMMAND,
                    WPARAM(IDNO.0 as usize),
                    LPARAM(no.0 as isize),
                );
            }
        }
    }
}
