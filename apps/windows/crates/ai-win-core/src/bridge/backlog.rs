use std::time::{Duration, Instant};

pub const MAX_RENDERER_SOCKETS: usize = 16;
pub const MAX_FRAME_PAYLOAD_BYTES: usize = 64 * 1024 * 1024;
pub const FRAME_BACKLOG_LIMIT: usize = 16 * 1024 * 1024;
pub const FRAME_BACKLOG_GRACE: Duration = Duration::from_secs(10);

// Each frame charges at least 48 bytes, so empty frames also consume a bounded number of slots.
const MAX_FRAME_METADATA_BYTES: usize = 256 * 1024;
const FRAME_OVERHEAD_BYTES: usize = 48;
// Regular metadata cannot spend this space. All active sockets and one immediate open/send
// failure can still report a close while a maximum regular batch awaits its ACK.
const TERMINAL_RESERVE_BYTES: usize =
    (MAX_RENDERER_SOCKETS + 1) * (FRAME_OVERHEAD_BYTES + 64 * 4 + 123);

#[derive(Debug, Clone, Copy, Default)]
pub struct FrameCost {
    payload: usize,
    metadata: usize,
}

impl FrameCost {
    pub fn new(payload: usize, socket_id_bytes: usize, reason_bytes: usize) -> Self {
        Self {
            payload,
            metadata: FRAME_OVERHEAD_BYTES + socket_id_bytes + reason_bytes,
        }
    }

    pub fn payload_bytes(self) -> usize {
        self.payload
    }

    pub fn bytes(self) -> usize {
        self.payload + self.metadata
    }

    pub fn exceeds_hard_limit(self) -> bool {
        self.payload > MAX_FRAME_PAYLOAD_BYTES || self.metadata > MAX_FRAME_METADATA_BYTES
    }

    pub(super) fn exceeds_terminal_limit(self) -> bool {
        self.payload > MAX_FRAME_PAYLOAD_BYTES
            || self.metadata > MAX_FRAME_METADATA_BYTES + TERMINAL_RESERVE_BYTES
    }
}

impl std::ops::Add for FrameCost {
    type Output = Self;

    fn add(self, other: Self) -> Self {
        Self {
            payload: self.payload + other.payload,
            metadata: self.metadata + other.metadata,
        }
    }
}

impl std::ops::Sub for FrameCost {
    type Output = Self;

    fn sub(self, other: Self) -> Self {
        Self {
            payload: self.payload - other.payload,
            metadata: self.metadata - other.metadata,
        }
    }
}

/// A sustained excess closes the stalled page's streams so it can reconnect from its cursor.
#[derive(Debug)]
pub struct FrameBacklog {
    limit_bytes: usize,
    grace: Duration,
    over_since: Option<Instant>,
}

impl Default for FrameBacklog {
    fn default() -> Self {
        Self::new(FRAME_BACKLOG_LIMIT, FRAME_BACKLOG_GRACE)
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

    pub fn deadline(&self) -> Option<Instant> {
        self.over_since.map(|start| start + self.grace)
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
