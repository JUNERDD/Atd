use std::collections::HashMap;
#[cfg(windows)]
use {
    std::cell::{Cell, RefCell},
    windows::Win32::{
        Foundation::{HWND, POINT, RECT},
        UI::WindowsAndMessaging::*,
    },
};

#[cfg(windows)]
thread_local! {
    static TOPMOST_TRACKER: RefCell<TopmostTracker> = RefCell::default();
}

#[cfg(windows)]
#[derive(Debug, Default)]
pub struct FocusPolicy {
    previous: Cell<Option<(HWND, u32)>>,
}

#[cfg(windows)]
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

#[cfg(windows)]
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

#[cfg(windows)]
pub fn is_displayed(hwnd: HWND) -> bool {
    // SAFETY: These functions accept a Window handle and report failure if it no longer exists.
    unsafe {
        !hwnd.is_invalid()
            && IsWindow(Some(hwnd)).as_bool()
            && IsWindowVisible(hwnd).as_bool()
            && !IsIconic(hwnd).as_bool()
    }
}

#[cfg(windows)]
fn external_process(hwnd: HWND) -> Option<u32> {
    if hwnd.is_invalid() {
        return None;
    }
    let mut pid = 0;
    // SAFETY: The optional process id output is writable.
    let _ = unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    (pid != 0 && pid != std::process::id()).then_some(pid)
}

#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct LowerDecision {
    entered: bool,
    strip_topmost: bool,
}

#[cfg_attr(not(windows), allow(dead_code))]
impl LowerDecision {
    const NOOP: Self = Self {
        entered: false,
        strip_topmost: false,
    };
    const NESTED: Self = Self {
        entered: true,
        strip_topmost: false,
    };
    const STRIP: Self = Self {
        entered: true,
        strip_topmost: true,
    };
}

#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Clone, Copy, Debug)]
struct LoweredWindow {
    depth: usize,
    restore_topmost: bool,
}

/// Tracks active `SystemPanelGuard` scopes per STA window so:
/// - Hidden topmost windows are never lowered and never lose `WS_EX_TOPMOST`.
/// - Visible topmost windows lowered by a guard restore `WS_EX_TOPMOST` even if hidden mid-guard,
///   unless `set_topmost(hwnd, false)` explicitly unpinned them while the guard was active.
/// - Nested guards on the same HWND only restore once the outermost guard drops.
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Default)]
struct TopmostTracker {
    lowered: HashMap<usize, LoweredWindow>,
}

#[cfg_attr(not(windows), allow(dead_code))]
impl TopmostTracker {
    fn begin_lower(
        &mut self,
        hwnd: usize,
        currently_displayed: bool,
        currently_topmost: bool,
    ) -> LowerDecision {
        if hwnd == 0 {
            return LowerDecision::NOOP;
        }
        if let Some(entry) = self.lowered.get_mut(&hwnd) {
            entry.depth += 1;
            return LowerDecision::NESTED;
        }
        if currently_displayed && currently_topmost {
            self.lowered.insert(
                hwnd,
                LoweredWindow {
                    depth: 1,
                    restore_topmost: true,
                },
            );
            LowerDecision::STRIP
        } else {
            LowerDecision::NOOP
        }
    }

    /// Records an explicit `set_topmost` call. Returns `true` if the caller should update Win32
    /// immediately; returns `false` while a `SystemPanelGuard` owns the lowered window so its
    /// final restore reflects the latest desired pin state without popping over a system dialog.
    fn note_explicit_topmost(&mut self, hwnd: usize, topmost: bool) -> bool {
        if let Some(entry) = self.lowered.get_mut(&hwnd) {
            entry.restore_topmost = topmost;
            return false;
        }
        true
    }

    fn end_lower(&mut self, hwnd: usize, window_exists: bool) -> bool {
        let Some(entry) = self.lowered.get_mut(&hwnd) else {
            return false;
        };
        entry.depth -= 1;
        if entry.depth > 0 {
            return false;
        }
        let restore_topmost = entry.restore_topmost;
        self.lowered.remove(&hwnd);
        window_exists && restore_topmost
    }
}

#[cfg(windows)]
#[derive(Debug)]
pub struct SystemPanelGuard(Option<HWND>);

#[cfg(windows)]
impl SystemPanelGuard {
    pub fn lower(hwnd: HWND) -> Self {
        let key = hwnd.0 as usize;
        let displayed = is_displayed(hwnd);
        // SAFETY: Topmost status is a synchronous query on a live displayed top-level window.
        let topmost = displayed
            && unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) } as u32 & WS_EX_TOPMOST.0 != 0;
        let decision =
            TOPMOST_TRACKER.with_borrow_mut(|tracker| tracker.begin_lower(key, displayed, topmost));
        if decision.strip_topmost {
            apply_topmost(hwnd, false);
        }
        Self(decision.entered.then_some(hwnd))
    }
}

#[cfg(windows)]
impl Drop for SystemPanelGuard {
    fn drop(&mut self) {
        let Some(hwnd) = self.0.take() else {
            return;
        };
        // SAFETY: IsWindow checks whether the opaque handle still refers to a live window.
        let exists = !hwnd.is_invalid() && unsafe { IsWindow(Some(hwnd)).as_bool() };
        let restore =
            TOPMOST_TRACKER.with_borrow_mut(|tracker| tracker.end_lower(hwnd.0 as usize, exists));
        if restore {
            apply_topmost(hwnd, true);
        }
    }
}

#[cfg(windows)]
pub fn set_topmost(hwnd: HWND, topmost: bool) {
    let apply = TOPMOST_TRACKER
        .with_borrow_mut(|tracker| tracker.note_explicit_topmost(hwnd.0 as usize, topmost));
    if apply {
        apply_topmost(hwnd, topmost);
    }
}

#[cfg(windows)]
fn apply_topmost(hwnd: HWND, topmost: bool) {
    // SAFETY: Z order is updated without moving, resizing, showing, or activating this window.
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hidden_pinned_panel_is_never_stripped_by_guard() {
        let mut tracker = TopmostTracker::default();
        let hwnd = 0x1001;
        assert_eq!(tracker.begin_lower(hwnd, false, true), LowerDecision::NOOP);
        assert!(tracker.note_explicit_topmost(hwnd, false));
        assert!(tracker.lowered.is_empty());
    }

    #[test]
    fn visible_pinned_panel_restores_even_if_hidden_mid_guard_and_respects_unpin() {
        let mut tracker = TopmostTracker::default();
        let hwnd = 0x2002;
        assert_eq!(tracker.begin_lower(hwnd, true, true), LowerDecision::STRIP);
        // Window still exists (even if hidden during guard): restoring preserves pinned state.
        assert!(tracker.end_lower(hwnd, true));
        assert!(tracker.lowered.is_empty());

        // Unpinning while a guard is active must prevent drop from re-pinning the window.
        assert_eq!(tracker.begin_lower(hwnd, true, true), LowerDecision::STRIP);
        assert!(!tracker.note_explicit_topmost(hwnd, false));
        assert!(!tracker.end_lower(hwnd, true));
        assert!(tracker.lowered.is_empty());

        // Unpinning then re-pinning during a guard keeps it lowered until drop, then restores.
        assert_eq!(tracker.begin_lower(hwnd, true, true), LowerDecision::STRIP);
        assert!(!tracker.note_explicit_topmost(hwnd, false));
        assert!(!tracker.note_explicit_topmost(hwnd, true));
        assert!(tracker.end_lower(hwnd, true));
    }

    #[test]
    fn nested_guards_restore_once_and_destroyed_windows_clean_up() {
        let mut tracker = TopmostTracker::default();
        let hwnd = 0x3003;
        assert_eq!(tracker.begin_lower(hwnd, true, true), LowerDecision::STRIP);
        assert_eq!(
            tracker.begin_lower(hwnd, true, false),
            LowerDecision::NESTED
        );
        assert!(!tracker.end_lower(hwnd, true));
        assert!(tracker.end_lower(hwnd, true));

        assert_eq!(tracker.begin_lower(hwnd, true, true), LowerDecision::STRIP);
        assert!(!tracker.end_lower(hwnd, false));
        assert!(tracker.lowered.is_empty());
    }
}
