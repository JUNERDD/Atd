use std::cell::Cell;
use windows::Win32::{
    Foundation::{HWND, POINT, RECT},
    UI::WindowsAndMessaging::*,
};

#[derive(Debug, Default)]
pub struct FocusPolicy {
    previous: Cell<Option<(HWND, u32)>>,
}

impl FocusPolicy {
    pub fn before_activation(&self) {
        // SAFETY: These queries hold no pointers to unmanaged Rust storage.
        let foreground = unsafe { GetForegroundWindow() };
        if let Some(pid) = external_process(foreground) {
            self.previous.set(Some((foreground, pid)));
        }
    }

    pub fn taking_keyboard(&self, hwnd: HWND) -> bool {
        self.before_activation();
        // SAFETY: The supplied window belongs to the STA and is visible before this call.
        unsafe { SetForegroundWindow(hwnd).as_bool() }
    }

    pub fn was_foreground(&self, hwnd: HWND) -> bool {
        // SAFETY: Query of the desktop foreground handle.
        unsafe { GetForegroundWindow() == hwnd }
    }

    pub fn restore(&self, successor: Option<HWND>) {
        // The caller observed keyboard ownership before starting the synchronous hide or close.
        // Windows may already have activated an unrelated window as part of that operation.
        if let Some(hwnd) = successor.filter(|hwnd| is_displayed(*hwnd)) {
            // SAFETY: Only a still-visible foreground-family window is offered focus.
            if unsafe { SetForegroundWindow(hwnd).as_bool() } {
                return;
            }
        }
        if let Some((hwnd, owner)) = self.previous.take()
            && external_process(hwnd) == Some(owner)
            && is_displayed(hwnd)
        {
            // SAFETY: The external window is still live and owned by its original process.
            let _ = unsafe { SetForegroundWindow(hwnd) };
        }
    }
}

pub fn unoccluded(hwnd: HWND) -> bool {
    if !is_displayed(hwnd) {
        return false;
    }
    let mut bounds = RECT::default();
    // SAFETY: The output is writable, HWND is verified above, and all queries are synchronous.
    unsafe {
        if GetWindowRect(hwnd, &mut bounds).is_err() {
            return false;
        }
        let middle = POINT {
            x: bounds.left + (bounds.right - bounds.left) / 2,
            y: bounds.top + (bounds.bottom - bounds.top) / 2,
        };
        let hit = WindowFromPoint(middle);
        !hit.is_invalid() && GetAncestor(hit, GA_ROOT) == hwnd
    }
}

pub fn is_displayed(hwnd: HWND) -> bool {
    // SAFETY: These functions accept a Window handle and report failure if it no longer exists.
    unsafe {
        !hwnd.is_invalid()
            && IsWindow(Some(hwnd)).as_bool()
            && IsWindowVisible(hwnd).as_bool()
            && !IsIconic(hwnd).as_bool()
    }
}

fn external_process(hwnd: HWND) -> Option<u32> {
    if hwnd.is_invalid() {
        return None;
    }
    let mut pid = 0;
    // SAFETY: The optional process id output is writable.
    let _ = unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    (pid != 0 && pid != std::process::id()).then_some(pid)
}

#[derive(Debug)]
pub struct SystemPanelGuard(Option<HWND>);

impl SystemPanelGuard {
    pub fn lower(hwnd: HWND) -> Self {
        // SAFETY: Topmost status is a synchronous query on a live top-level window.
        let topmost = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) } as u32 & WS_EX_TOPMOST.0 != 0;
        if topmost {
            set_topmost(hwnd, false);
        }
        Self(topmost.then_some(hwnd))
    }
}

impl Drop for SystemPanelGuard {
    fn drop(&mut self) {
        if let Some(hwnd) = self.0.filter(|hwnd| is_displayed(*hwnd)) {
            set_topmost(hwnd, true);
        }
    }
}

pub fn set_topmost(hwnd: HWND, topmost: bool) {
    // SAFETY: Z order is updated without moving, resizing, or activating this window.
    let _ = unsafe {
        SetWindowPos(
            hwnd,
            Some(if topmost {
                HWND_TOPMOST
            } else {
                HWND_NOTOPMOST
            }),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        )
    };
}
