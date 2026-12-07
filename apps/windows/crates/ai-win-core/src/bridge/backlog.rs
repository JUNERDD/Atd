use std::time::{Duration, Instant};

/// A sustained excess closes the stalled page's streams so it can reconnect from its cursor.
#[derive(Debug)]
pub struct FrameBacklog {
    limit_bytes: usize,
    grace: Duration,
    over_since: Option<Instant>,
}

impl Default for FrameBacklog {
    fn default() -> Self {
        Self::new(16 * 1024 * 1024, Duration::from_secs(10))
    }
}

impl FrameBacklog {
    pub fn new(limit_bytes: usize, grace: Duration) -> Self {
        Self {
            limit_bytes,
            grace,
            over_since: None,
        }
    }

    pub fn exceeded(&mut self, pending_bytes: usize, now: Instant) -> bool {
        if pending_bytes <= self.limit_bytes {
            self.over_since = None;
            return false;
        }
        let since = self.over_since.get_or_insert(now);
        if now.saturating_duration_since(*since) < self.grace {
            return false;
        }
        self.over_since = None;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requires_a_continuous_stall_and_resets_after_reporting() {
        let mut backlog = FrameBacklog::default();
        let limit = 16 * 1024 * 1024;
        let start = Instant::now();
        let at = |seconds| start + Duration::from_secs(seconds);
        assert!(!backlog.exceeded(limit + 1, at(0)));
        assert!(!backlog.exceeded(limit, at(9)));
        assert!(!backlog.exceeded(limit + 1, at(10)));
        assert!(!backlog.exceeded(limit + 1, at(19)));
        assert!(backlog.exceeded(limit + 1, at(20)));
        assert!(!backlog.exceeded(limit + 1, at(20)));
    }
}
