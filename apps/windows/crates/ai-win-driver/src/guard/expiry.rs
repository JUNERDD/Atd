use ai_win_driver_kit::{DriverFailure, DriverRefusalCode};
use std::time::{Duration, Instant};
use windows::Win32::{
    Foundation::FILETIME, System::SystemInformation::GetSystemTimePreciseAsFileTime,
};

#[derive(Clone, Copy)]
pub(crate) struct Expiry {
    filetime: u64,
    pub monotonic: Instant,
}

impl Expiry {
    pub(crate) fn new(filetime: u64) -> Result<Self, DriverFailure> {
        let now = Instant::now();
        let remaining = filetime.checked_sub(clock()).ok_or_else(expired)?;
        if remaining == 0 {
            return Err(expired());
        }
        if remaining > 36_000_000_000 {
            return Err(DriverFailure::new(
                DriverRefusalCode::BadRequest,
                "The target authorization exceeds one hour",
            ));
        }
        Ok(Self {
            filetime,
            monotonic: now + Duration::from_nanos(remaining * 100),
        })
    }

    pub(crate) fn check(self) -> Result<(), DriverFailure> {
        if Instant::now() >= self.monotonic || clock() >= self.filetime {
            return Err(expired());
        }
        Ok(())
    }
}

pub(super) fn ticks(time: FILETIME) -> u64 {
    u64::from(time.dwHighDateTime) << 32 | u64::from(time.dwLowDateTime)
}

fn clock() -> u64 {
    // SAFETY: This system clock query takes no input pointers and returns the complete FILETIME.
    ticks(unsafe { GetSystemTimePreciseAsFileTime() })
}

fn expired() -> DriverFailure {
    DriverFailure::new(DriverRefusalCode::Cancelled, "The target grant expired")
}
