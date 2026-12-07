use super::authorization::Shell;
use crate::guard::{DisturbanceGuard, Expiry, Revocation, Target};
use ai_win_driver_kit::{DriverFailure, DriverRefusalCode as Code, DriverTarget};
use std::env;

const PROPERTY_PREFIX: &str = "Atd.Computer.Selection.";

pub(super) struct Grant {
    target: Target,
    pub expires: Expiry,
    pub foreground: bool,
    _guard: DisturbanceGuard,
}

impl Grant {
    pub(super) fn from_shell(
        shell: &Shell,
        revocation: &Revocation,
    ) -> Result<Option<Self>, DriverFailure> {
        let Some(pid) = env::var_os("AI_COMPUTER_DRIVER_TARGET_PID") else {
            return Ok(None);
        };
        let pid = pid
            .into_string()
            .ok()
            .and_then(|v| v.parse::<u32>().ok())
            .filter(|&pid| pid != 0)
            .ok_or_else(bad_grant)?;
        let window_id = read("AI_COMPUTER_DRIVER_TARGET_HWND")
            .filter(|id| *id > 0)
            .ok_or_else(bad_grant)?;
        let created = read("AI_COMPUTER_DRIVER_TARGET_CREATED_FILETIME")
            .filter(|&time| time != 0)
            .ok_or_else(bad_grant)?;
        let expires =
            Expiry::new(read("AI_COMPUTER_DRIVER_EXPIRES_FILETIME").ok_or_else(bad_grant)?)?;
        let property = env::var("AI_COMPUTER_DRIVER_WINDOW_PROPERTY")
            .ok()
            .filter(|name| valid_property(name))
            .ok_or_else(bad_grant)?;
        let wire = DriverTarget { pid, window_id };
        shell.check()?;
        crate::screen_state::check()?;
        // Begin monitoring before opening the process. The independently checked shell marker was
        // attached to this window instance when enumerated and remains required throughout.
        let guard = DisturbanceGuard::start(wire, &property, revocation.clone(), expires)?;
        let target = Target::bind(wire, created, &property)?;
        shell.check()?;
        revocation.check()?;
        expires.check()?;
        target.check()?;
        Ok(Some(Self {
            target,
            expires,
            foreground: env::var("AI_COMPUTER_DRIVER_FOREGROUND_ALLOWED")
                .ok()
                .as_deref()
                == Some("1"),
            _guard: guard,
        }))
    }

    pub(super) fn wire(&self) -> DriverTarget {
        self.target.wire
    }

    pub(super) fn checked_target(
        &self,
        request: DriverTarget,
        revocation: &Revocation,
    ) -> Result<&Target, DriverFailure> {
        if self.wire() != request {
            return Err(DriverFailure::new(
                Code::TargetGone,
                "The requested window is outside the authorized grant",
            ));
        }
        revocation.check()?;
        self.expires.check()?;
        revocation.check_target(&self.target)?;
        Ok(&self.target)
    }
}

fn read<T: std::str::FromStr>(name: &str) -> Option<T> {
    env::var(name).ok()?.parse().ok()
}

fn bad_grant() -> DriverFailure {
    DriverFailure::new(
        Code::CapabilityUnavailable,
        "The authorized target grant is missing or invalid",
    )
}

fn valid_property(name: &str) -> bool {
    let Some(uuid) = name.strip_prefix(PROPERTY_PREFIX) else {
        return false;
    };
    uuid.len() == 36
        && uuid.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}
