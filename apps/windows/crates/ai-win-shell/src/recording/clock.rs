use super::{mf_writer::TICKS_PER_SECOND, wasapi_audio::RATE};
use std::time::{Duration, Instant};

#[derive(Default)]
pub(super) struct Clock {
    elapsed: Duration,
    started: Option<Instant>,
}

impl Clock {
    pub fn resume(&mut self, now: Instant) {
        self.started.get_or_insert(now);
    }

    pub fn pause(&mut self, now: Instant) {
        if let Some(started) = self.started.take() {
            self.elapsed += now.saturating_duration_since(started);
        }
    }

    pub fn timeline(&self, now: Instant) -> Duration {
        self.elapsed
            + self.started.map_or(Duration::ZERO, |started| {
                now.saturating_duration_since(started)
            })
    }
}

pub(super) fn ticks(duration: Duration) -> i64 {
    (duration.as_nanos() / 100) as i64
}

pub(super) fn audio_ticks(frames: usize) -> i64 {
    frames as i64 * TICKS_PER_SECOND / i64::from(RATE)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn excludes_pause_and_repeated_state_changes() {
        let start = Instant::now();
        let mut clock = Clock::default();
        clock.resume(start);
        clock.resume(start + Duration::from_secs(1));
        clock.pause(start + Duration::from_secs(2));
        clock.pause(start + Duration::from_secs(20));
        assert_eq!(
            clock.timeline(start + Duration::from_secs(20)),
            Duration::from_secs(2)
        );
        clock.resume(start + Duration::from_secs(27));
        assert_eq!(
            ticks(clock.timeline(start + Duration::from_secs(30))),
            5 * TICKS_PER_SECOND
        );
        assert_eq!(audio_ticks(48_000), TICKS_PER_SECOND);
    }
}
