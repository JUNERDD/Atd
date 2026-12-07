mod disturbance_guard;
mod expiry;
mod target;
mod uipi;

pub(crate) use disturbance_guard::{DisturbanceGuard, SYNTHETIC_TAG, require_quiet};
pub(crate) use expiry::Expiry;
pub(crate) use target::Target;

use crate::server::authorization::Shell;
use ai_win_driver_kit::{
    DriverFailure, DriverRefusalCode as Code, SECURE_DESKTOP_MESSAGE, SESSION_REVOKED_MESSAGE,
};
use std::{
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU8, AtomicU32, AtomicU64, AtomicUsize, Ordering},
    },
    time::Instant,
};
use windows::Win32::{
    Foundation::{GetHandleInformation, HANDLE, HWND},
    System::{SystemInformation::GetTickCount, Threading::SetEvent},
    UI::Shell::IVirtualDesktopManager,
};

#[derive(Default)]
struct Session {
    stop: AtomicU8,
    disturbance: AtomicBool,
    own_input: AtomicBool,
    previous: AtomicUsize,
    input_generation: AtomicU64,
    previous_invalidated: AtomicBool,
    foreground_watch_started: AtomicU32,
    activating: AtomicBool,
    saw_target_focus: AtomicBool,
    revoked_event: Option<OwnedHandle>,
}

#[derive(Clone, Default)]
pub(crate) struct Revocation(Arc<Session>);

#[repr(u8)]
#[derive(Clone, Copy)]
pub(crate) enum Stop {
    Cancelled = 1,
    Input = 2,
    Secure = 3,
    Destroyed = 4,
    Escape = 5,
    Expired = 6,
    ForegroundChanged = 7,
    UserFocus = 8,
}

impl Revocation {
    pub(crate) fn from_shell(_authenticated: &Shell) -> Self {
        if std::env::var_os("AI_COMPUTER_DRIVER_TARGET_PID").is_none() {
            return Self::default();
        }
        let event = std::env::var("AI_COMPUTER_DRIVER_REVOKED_EVENT")
            .ok()
            .and_then(|value| value.parse::<usize>().ok())
            .filter(|&value| value != 0 && value != usize::MAX)
            .and_then(|value| {
                let handle = HANDLE(std::ptr::without_provenance_mut(value));
                // SAFETY: A verified shell explicitly inherited a distinct EVENT_MODIFY_STATE
                // handle. The lookup checks handle validity before adopting that reference.
                unsafe {
                    GetHandleInformation(handle, &mut 0).ok()?;
                    Some(OwnedHandle::from_raw_handle(handle.0))
                }
            });
        Self(Arc::new(Session {
            revoked_event: event,
            ..Default::default()
        }))
    }

    pub(crate) fn stop(&self, reason: Stop) {
        if matches!(
            reason,
            Stop::Input
                | Stop::Escape
                | Stop::Secure
                | Stop::Destroyed
                | Stop::ForegroundChanged
                | Stop::UserFocus
        ) {
            self.0.disturbance.store(true, Ordering::Release);
        }
        if self
            .0
            .stop
            .compare_exchange(0, reason as u8, Ordering::AcqRel, Ordering::Relaxed)
            .is_ok()
            && let Some(event) = &self.0.revoked_event
        {
            // SAFETY: The authenticated shell supplied this private event handle and we retain
            // it until worker teardown. Signaling it only informs the shell that the grant ended.
            let _ = unsafe { SetEvent(HANDLE(event.as_raw_handle())) };
        }
    }

    pub(crate) fn check(&self) -> Result<(), DriverFailure> {
        let (code, message) = match self.0.stop.load(Ordering::Acquire) {
            0 => return Ok(()),
            2 => (
                Code::UserTyping,
                "User input interrupted the authorized session",
            ),
            3 => (Code::SecureInput, SESSION_REVOKED_MESSAGE),
            4 => (Code::TargetGone, "The granted window closed"),
            5 => (Code::Cancelled, "Escape stopped the authorized session"),
            6 => (Code::Cancelled, "The target grant expired"),
            7 => (
                Code::Cancelled,
                "The foreground window changed during background UI Automation",
            ),
            8 => (
                Code::Cancelled,
                "The previous foreground window changed before activation",
            ),
            _ => (Code::Cancelled, "The authorized session was cancelled"),
        };
        Err(DriverFailure::new(code, message))
    }

    pub(crate) fn check_target(&self, target: &Target) -> Result<(), DriverFailure> {
        let result = target.check();
        if matches!(result, Err(ref error) if error.code == Code::TargetGone) {
            self.stop(Stop::Destroyed);
        }
        result
    }

    pub(crate) fn watch_foreground(&self, hwnd: HWND) -> ForegroundWatch<'_> {
        self.0.previous.store(0, Ordering::Release);
        self.0.saw_target_focus.store(false, Ordering::Release);
        self.0.activating.store(false, Ordering::Release);
        self.0.previous_invalidated.store(false, Ordering::Release);
        // SAFETY: The native monotonic tick records which foreground notifications are relevant.
        self.0
            .foreground_watch_started
            .store(unsafe { GetTickCount() }, Ordering::Release);
        self.0.previous.store(hwnd.0.addr(), Ordering::Release);
        ForegroundWatch(self)
    }
    pub(crate) fn window_destroyed(&self, hwnd: HWND) {
        if !hwnd.is_invalid() && self.0.previous.load(Ordering::Acquire) == hwnd.0.addr() {
            self.0.previous_invalidated.store(true, Ordering::Release);
        }
    }

    fn foreground_changed(&self, window: HWND, target: i64, event_time: u32) {
        let previous = self.0.previous.load(Ordering::Acquire);
        if previous == 0
            || event_time.wrapping_sub(self.0.foreground_watch_started.load(Ordering::Acquire))
                >= (1 << 31)
        {
            return;
        }
        let window = window.0.addr();
        let activating = self.0.activating.load(Ordering::Acquire);
        if activating && window as i64 == target {
            self.0.saw_target_focus.store(true, Ordering::Release);
        } else if window != previous || self.0.saw_target_focus.load(Ordering::Acquire) {
            self.0.previous_invalidated.store(true, Ordering::Release);
            if !activating {
                self.stop(Stop::UserFocus);
            }
        }
    }

    pub(crate) fn input_generation(&self) -> u64 {
        self.0.input_generation.load(Ordering::Acquire)
    }

    pub(crate) fn require_input_generation(&self, generation: u64) -> Result<(), DriverFailure> {
        if self.input_generation() == generation {
            return Ok(());
        }
        Err(DriverFailure::new(
            Code::StaleElement,
            "The authorized control or protection state changed before dispatch",
        ))
    }

    pub(crate) fn input_changed(&self) {
        self.0.input_generation.fetch_add(1, Ordering::AcqRel);
    }

    fn saw_own_input(&self) {
        self.0.own_input.store(true, Ordering::Release);
    }

    fn has_own_input(&self) -> bool {
        self.0.own_input.load(Ordering::Acquire)
    }

    pub(crate) fn can_restore(&self) -> bool {
        !self.0.disturbance.load(Ordering::Acquire)
            && !self.0.previous_invalidated.load(Ordering::Acquire)
    }
}

pub(crate) struct ForegroundWatch<'a>(&'a Revocation);

impl ForegroundWatch<'_> {
    pub(crate) fn allow_activation(&self) {
        self.0.0.activating.store(true, Ordering::Release);
    }
}

impl Drop for ForegroundWatch<'_> {
    fn drop(&mut self) {
        self.0.0.previous.store(0, Ordering::Release);
    }
}

#[derive(Clone, Default)]
pub(crate) struct RequestCancel(Arc<AtomicBool>);

impl RequestCancel {
    pub(crate) fn stop(&self) {
        self.0.store(true, Ordering::Release);
    }

    pub(crate) fn check(&self) -> Result<(), DriverFailure> {
        if self.0.load(Ordering::Acquire) {
            return Err(DriverFailure::new(
                Code::Cancelled,
                "The operation was cancelled",
            ));
        }
        Ok(())
    }
}

pub(crate) struct Operation<'a> {
    pub target: &'a Target,
    pub shell: &'a Shell,
    pub cancellation: &'a Revocation,
    pub request_cancel: &'a RequestCancel,
    pub expires: Expiry,
    pub deadline: Instant,
    pub desktop: Option<&'a IVirtualDesktopManager>,
}

impl Operation<'_> {
    pub(crate) fn check(&self) -> Result<(), DriverFailure> {
        self.liveness()?;
        active_desktop(self.desktop, self.target.hwnd)?;
        self.liveness()
    }

    pub(crate) fn input_preflight(&self) -> Result<(), DriverFailure> {
        self.liveness()?;
        active_desktop(self.desktop, self.target.hwnd)
    }

    pub(crate) fn check_input_generation(&self, generation: u64) -> Result<(), DriverFailure> {
        self.check_lifetime()?;
        if !crate::screen_state::interactive_desktop() {
            self.cancellation.stop(Stop::Secure);
            return Err(DriverFailure::new(
                Code::SecureInput,
                SECURE_DESKTOP_MESSAGE,
            ));
        }
        self.cancellation.require_input_generation(generation)?;
        self.cancellation.check()?;
        self.request_cancel.check()
    }

    fn liveness(&self) -> Result<(), DriverFailure> {
        self.check_lifetime()?;
        crate::screen_state::check().inspect_err(|_| self.cancellation.stop(Stop::Secure))
    }

    pub(crate) fn check_lifetime(&self) -> Result<(), DriverFailure> {
        self.cancellation.check()?;
        self.request_cancel.check()?;
        self.shell.check()?;
        self.expires
            .check()
            .inspect_err(|_| self.cancellation.stop(Stop::Expired))?;
        if Instant::now() >= self.deadline {
            return Err(DriverFailure::new(
                Code::Cancelled,
                "The operation deadline elapsed",
            ));
        }
        self.cancellation.check_target(self.target)
    }
}

pub(crate) fn active_desktop(
    manager: Option<&IVirtualDesktopManager>,
    hwnd: HWND,
) -> Result<(), DriverFailure> {
    let unavailable = || {
        DriverFailure::new(
            Code::CapabilityUnavailable,
            "The active virtual desktop could not be verified",
        )
    };
    let manager = manager.ok_or_else(unavailable)?;
    // SAFETY: The manager belongs to the current COM apartment and hwnd is a validated handle.
    if !unsafe { manager.IsWindowOnCurrentVirtualDesktop(hwnd) }
        .map_err(|_| unavailable())?
        .as_bool()
    {
        return Err(DriverFailure::new(
            Code::OffSpace,
            "The granted window is on another virtual desktop",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn focus_switch_during_preflight_revokes_before_driver_activation() {
        let state = Revocation::default();
        let first = HWND(std::ptr::without_provenance_mut(1));
        let second = HWND(std::ptr::without_provenance_mut(2));
        let _watch = state.watch_foreground(first);
        // SAFETY: The clock query accepts no handles. The fake HWNDs are compared as values only.
        let event_time = unsafe { GetTickCount() };
        state.foreground_changed(second, 3, event_time);
        assert_eq!(state.check().unwrap_err().code, Code::Cancelled);
        assert!(!state.can_restore());
    }
}
