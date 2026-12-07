use std::time::{Duration, Instant};

#[derive(Debug, Default)]
pub struct SupervisorPolicy {
    exits: Vec<Instant>,
    attempt: u32,
    live_since: Option<Instant>,
}

impl SupervisorPolicy {
    pub fn connected(&mut self, now: Instant) {
        self.live_since = Some(now);
    }

    /// A third exit inside five minutes opens the circuit until a manual restart.
    pub fn exited(&mut self, now: Instant) -> Option<Duration> {
        if self
            .live_since
            .take()
            .is_some_and(|at| now.duration_since(at) >= Duration::from_secs(60))
        {
            self.attempt = 0;
        }
        self.exits
            .retain(|at| now.duration_since(*at) < Duration::from_secs(300));
        self.exits.push(now);
        let delay = Duration::from_millis((500u64 << self.attempt.min(5)).min(15_000));
        self.attempt = self.attempt.saturating_add(1);
        (self.exits.len() < 3).then_some(delay)
    }

    pub fn reset(&mut self) {
        *self = Self::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn healthy_uptime_resets_delay_but_only_manual_restart_clears_breaker() {
        let mut policy = SupervisorPolicy::default();
        let t = Instant::now();
        assert_eq!(policy.exited(t), Some(Duration::from_millis(500)));
        policy.connected(t);
        assert_eq!(
            policy.exited(t + Duration::from_secs(60)),
            Some(Duration::from_millis(500))
        );
        assert!(policy.exited(t + Duration::from_secs(61)).is_none());
        policy.reset();
        assert_eq!(policy.exited(t), Some(Duration::from_millis(500)));
        assert_eq!(policy.exited(t), Some(Duration::from_millis(1000)));
    }
}
