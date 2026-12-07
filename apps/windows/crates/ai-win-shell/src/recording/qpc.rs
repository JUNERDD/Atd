use std::time::{Duration, Instant};

windows::core::link!("kernel32.dll" "system" fn QueryPerformanceCounter(value: *mut i64) -> i32);
windows::core::link!("kernel32.dll" "system" fn QueryPerformanceFrequency(value: *mut i64) -> i32);

/// WASAPI reports the QPC time of the first frame in 100 ns units. Windows Rust
/// Instants use the same monotonic counter; sample both clocks to establish their offset.
pub(super) struct Reference {
    wall: Instant,
    ticks: u64,
}

impl Reference {
    pub(super) fn open() -> Option<Self> {
        let (mut frequency, mut count) = (0, 0);
        // SAFETY: Both queries write one i64 into caller-owned storage.
        if unsafe { QueryPerformanceFrequency(&mut frequency) } == 0 || frequency <= 0 {
            return None;
        }
        let before = Instant::now();
        // SAFETY: count remains live throughout the synchronous query.
        if unsafe { QueryPerformanceCounter(&mut count) } == 0 || count < 0 {
            return None;
        }
        let after = Instant::now();
        let ticks = u64::try_from(count as u128 * 10_000_000 / frequency as u128).ok()?;
        Some(Self {
            wall: before + after.duration_since(before) / 2,
            ticks,
        })
    }

    pub(super) fn instant(&self, ticks: u64, observed: Instant) -> Option<Instant> {
        let offset = Duration::from_nanos(ticks.abs_diff(self.ticks).checked_mul(100)?);
        let timestamp = if ticks >= self.ticks {
            self.wall.checked_add(offset)?
        } else {
            self.wall.checked_sub(offset)?
        };
        // An old driver buffer or broken timestamp is lost rather than redated. A
        // small tolerance covers the clock read and device scheduling granularity.
        (timestamp <= observed + Duration::from_millis(20)
            && observed.saturating_duration_since(timestamp) <= Duration::from_secs(2))
        .then_some(timestamp)
    }
}
