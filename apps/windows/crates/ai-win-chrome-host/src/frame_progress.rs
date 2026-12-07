use std::{
    sync::{Mutex, PoisonError},
    time::{Duration, Instant},
};

/// Idle is separate from an in-flight frame. A successful byte count in either direction
/// resets this pump's deadline. Waiting for the first byte of the next frame never times out.
#[derive(Default)]
pub(super) struct FrameProgress(Mutex<Option<Instant>>);

impl FrameProgress {
    pub fn bytes(&self, count: usize, now: Instant) {
        if count != 0 {
            *self.0.lock().unwrap_or_else(PoisonError::into_inner) = Some(now);
        }
    }

    pub fn complete(&self) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = None;
    }

    pub fn expired(&self, now: Instant, timeout: Duration) -> bool {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .is_some_and(|last| now.saturating_duration_since(last) >= timeout)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_progress_only_expires_an_in_flight_frame() {
        let first = FrameProgress::default();
        let other = FrameProgress::default();
        let origin = Instant::now();
        let timeout = Duration::from_secs(5);
        assert!(!first.expired(origin + timeout * 5, timeout));
        first.bytes(1, origin);
        assert!(!first.expired(origin + timeout - Duration::from_millis(1), timeout));
        first.bytes(0, origin + timeout - Duration::from_millis(1));
        assert!(first.expired(origin + timeout, timeout));
        assert!(!other.expired(origin + timeout, timeout));
        first.complete();
        assert!(!first.expired(origin + timeout * 10, timeout));
    }

    #[test]
    fn repeated_slow_progress_keeps_a_frame_live_past_the_first_deadline() {
        let progress = FrameProgress::default();
        let origin = Instant::now();
        let timeout = Duration::from_secs(5);
        for index in 0..4 {
            let last = origin + Duration::from_secs(index * 4);
            progress.bytes(1, last);
            assert!(!progress.expired(last + Duration::from_secs(4), timeout));
        }
        assert!(progress.expired(origin + Duration::from_secs(17), timeout));
    }
}
