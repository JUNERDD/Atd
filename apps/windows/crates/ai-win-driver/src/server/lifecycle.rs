use super::authorization::Shell;
use crate::guard::{DisturbanceGuard, Revocation, Target};
use ai_win_driver_kit::{DriverFailure, DriverRefusalCode as Code, DriverTarget};
use std::{
    env,
    time::{Duration, Instant},
};

pub(super) struct Grant {
    pub wire: DriverTarget,
    pub expires: Instant,
    pub foreground: bool,
    pub target: Option<Target>,
    guard: Option<DisturbanceGuard>,
}

impl Grant {
    pub(super) fn from_shell(_shell: &Shell) -> Option<Self> {
        let pid = env::var("AI_COMPUTER_DRIVER_TARGET_PID")
            .ok()?
            .parse()
            .ok()?;
        let window_id = env::var("AI_COMPUTER_DRIVER_TARGET_HWND")
            .ok()?
            .parse()
            .ok()?;
        let ttl = env::var("AI_COMPUTER_DRIVER_TTL_MS").ok()?.parse().ok()?;
        if pid == 0 || window_id <= 0 || !(1..=3_600_000).contains(&ttl) {
            return None;
        }
        Some(Self {
            wire: DriverTarget { pid, window_id },
            expires: Instant::now() + Duration::from_millis(ttl),
            foreground: env::var("AI_COMPUTER_DRIVER_FOREGROUND_ALLOWED")
                .ok()
                .as_deref()
                == Some("1"),
            target: None,
            guard: None,
        })
    }

    pub(super) fn checked_target(
        &mut self,
        request: DriverTarget,
        revocation: &Revocation,
    ) -> Result<&Target, DriverFailure> {
        if self.wire != request {
            return Err(DriverFailure::new(
                Code::TargetGone,
                "The requested window is outside the authorized grant",
            ));
        }
        revocation.check()?;
        if Instant::now() >= self.expires {
            return Err(DriverFailure::new(
                Code::Cancelled,
                "The target grant expired",
            ));
        }
        crate::screen_state::check()?;
        if self.target.is_none() {
            let target = Target::bind(self.wire)?;
            self.guard = Some(DisturbanceGuard::start(
                self.wire,
                revocation.clone(),
                self.expires,
            )?);
            self.target = Some(target);
        }
        Ok(self.target.as_ref().expect("initialized target"))
    }
}
