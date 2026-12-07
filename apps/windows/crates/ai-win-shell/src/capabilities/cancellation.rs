pub(super) use ai_win_relay::service_operations::ServiceCalls as Calls;
use ai_win_relay::service_operations::{Invocation, ServiceOperation};
use serde_json::Value;
use std::cell::RefCell;
use windows::Win32::{
    Foundation::{HWND, LPARAM, WPARAM},
    System::Threading::GetCurrentThreadId,
    UI::WindowsAndMessaging::*,
};

struct Dialog {
    timer: usize,
    owner: HWND,
    invocation: Invocation,
}
thread_local! {static WATCH:RefCell<Option<Dialog>>=const {RefCell::new(None)};}

pub(super) fn run_sync(
    owner: HWND,
    reply: ServiceOperation,
    run: impl FnOnce(&Invocation) -> Result<Value, String>,
) {
    if !reply.is_active() {
        return;
    }
    if let Some(_watch) = Watch::start(owner, reply.invocation()) {
        let result = run(reply.invocation());
        reply.complete(result);
    } else {
        reply.busy();
    }
}

struct Watch(usize);
impl Watch {
    pub fn start(owner: HWND, invocation: &Invocation) -> Option<Self> {
        // SAFETY: The timer callback and watch live on this STA. A dialog's nested Windows
        // message loop dispatches timer procs even while the outer app_loop cannot drain events.
        if WATCH.with(|slot| slot.borrow().is_some()) {
            return None;
        }
        // SAFETY: The timer and its callback are confined to this UI thread.
        let timer = unsafe { SetTimer(None, 0, 80, Some(cancel_dialog)) };
        if timer == 0 {
            return None;
        }
        WATCH.with(|slot| {
            *slot.borrow_mut() = Some(Dialog {
                timer,
                owner,
                invocation: invocation.clone(),
            })
        });
        Some(Self(timer))
    }
}
impl Drop for Watch {
    fn drop(&mut self) {
        WATCH.with(|s| s.borrow_mut().take());
        // SAFETY: This thread owns the timer returned by SetTimer.
        unsafe {
            let _ = KillTimer(None, self.0);
        }
    }
}

unsafe extern "system" fn cancel_dialog(_: HWND, _: u32, id: usize, _: u32) {
    let owner = WATCH.with(|slot| {
        let watch = slot.try_borrow().ok()?;
        let w = watch.as_ref()?;
        (w.timer == id && !w.invocation.is_active()).then_some(w.owner)
    });
    let Some(owner) = owner else { return };
    // SAFETY: Close only the native dialog directly owned by this specific window and UI thread.
    unsafe {
        let dialog = GetLastActivePopup(owner);
        if dialog == owner
            || GetWindow(dialog, GW_OWNER).ok() != Some(owner)
            || GetWindowThreadProcessId(dialog, None) != GetCurrentThreadId()
        {
            return;
        }
        let mut buffer = [0u16; 16];
        let len = GetClassNameW(dialog, &mut buffer);
        if len == 6 && buffer[..6] == [35, 51, 50, 55, 55, 48] {
            let _ = PostMessageW(Some(dialog), WM_CLOSE, WPARAM(0), LPARAM(0));
        }
    }
}

pub fn still_active() -> bool {
    WATCH.with(|s| s.borrow().as_ref().is_none_or(|w| w.invocation.is_active()))
}
