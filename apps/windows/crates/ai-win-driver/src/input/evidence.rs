use std::time::{Duration, Instant};

pub(super) struct Evidence {
    generation: u64,
    sampled_at: Instant,
}

impl Evidence {
    pub(super) fn new(generation: u64, sampled_at: Instant) -> Self {
        Self {
            generation,
            sampled_at,
        }
    }

    pub(super) fn current(&self, generation: u64, now: Instant) -> bool {
        self.same_generation(generation) && self.fresh(now)
    }

    pub(super) fn same_generation(&self, generation: u64) -> bool {
        generation == self.generation
    }

    pub(super) fn fresh(&self, now: Instant) -> bool {
        now.saturating_duration_since(self.sampled_at) < Duration::from_millis(400)
    }
}

pub(super) fn may_have_dispatched(prior: bool, inserted: usize) -> bool {
    prior || inserted != 0
}
