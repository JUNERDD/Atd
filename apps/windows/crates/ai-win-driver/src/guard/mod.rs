mod disturbance_guard;
mod target;
mod uipi;

pub(crate) use disturbance_guard::{DisturbanceGuard, SYNTHETIC_TAG, require_quiet};
pub(crate) use target::Target;

use crate::server::authorization::Shell;
use ai_win_driver_kit::{DriverFailure, DriverRefusalCode as Code, SESSION_REVOKED_MESSAGE};
use std::sync::{
    Arc,
    atomic::{AtomicU8, Ordering},
};
use std::time::Instant;

#[derive(Clone, Default)]
pub(crate) struct Revocation(Arc<AtomicU8>);

#[repr(u8)]
#[derive(Clone, Copy)]
pub(crate) enum Stop {
    Cancelled = 1,
    Input = 2,
    Secure = 3,
    Destroyed = 4,
    Escape = 5,
}

impl Revocation {
    pub(crate) fn stop(&self, reason: Stop) {
        let _ = self
            .0
            .compare_exchange(0, reason as u8, Ordering::AcqRel, Ordering::Relaxed);
    }

    pub(crate) fn check(&self) -> Result<(), DriverFailure> {
        let (code, message) = match self.0.load(Ordering::Acquire) {
            0 => return Ok(()),
            2 => (
                Code::UserTyping,
                "User input interrupted the authorized session",
            ),
            3 => (Code::SecureInput, SESSION_REVOKED_MESSAGE),
            4 => (Code::TargetGone, "The granted window closed"),
            5 => (Code::Cancelled, "Escape stopped the authorized session"),
            _ => (Code::Cancelled, "The authorized session was cancelled"),
        };
        Err(DriverFailure::new(code, message))
    }
}

pub(crate) struct Operation<'a> {
    pub target: &'a Target,
    pub(crate) shell: &'a Shell,
    pub cancellation: &'a Revocation,
    pub deadline: Instant,
}

impl Operation<'_> {
    pub(crate) fn check(&self) -> Result<(), DriverFailure> {
        self.cancellation.check()?;
        self.shell.check()?;
        if Instant::now() >= self.deadline {
            return Err(DriverFailure::new(
                Code::Cancelled,
                "The operation deadline elapsed",
            ));
        }
        self.target.check()?;
        crate::screen_state::check()
    }
}
