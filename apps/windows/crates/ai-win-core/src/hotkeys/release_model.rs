pub const POLL_MS: u32 = 16;
const QUIET_MS: u32 = 32;
pub const TIMEOUT_MS: u32 = 5_000;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ReleaseStep {
    Waiting,
    Ready,
    Cancelled,
}

#[derive(Clone, Copy, Debug)]
pub struct Release {
    started: u32,
    quiet_since: Option<u32>,
}

impl Release {
    pub fn new(started: u32) -> Self {
        Self {
            started,
            quiet_since: None,
        }
    }

    /// A registered key can go down and back up between position polls.
    pub fn restart_quiet(&mut self) {
        self.quiet_since = None;
    }

    /// Each poll confirms both the target and the observed keys. The clock wraps like
    /// GetTickCount; gaps longer than the bounded handoff lifetime always abort.
    pub fn poll(&mut self, now: u32, held: bool, valid: bool) -> ReleaseStep {
        if !valid || now.wrapping_sub(self.started) >= TIMEOUT_MS {
            return ReleaseStep::Cancelled;
        }
        if held {
            self.quiet_since = None;
            return ReleaseStep::Waiting;
        }
        let released = *self.quiet_since.get_or_insert(now);
        if now.wrapping_sub(released) >= QUIET_MS {
            ReleaseStep::Ready
        } else {
            ReleaseStep::Waiting
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{ReleaseStep::*, *};

    #[test]
    fn waits_for_both_release_and_quiet_with_repress_reset() {
        let mut release = Release::new(0);
        for (at, held) in [
            (16, true),
            (32, true),
            (48, false),
            (64, true),
            (80, false),
            (96, false),
        ] {
            assert_eq!(release.poll(at, held, true), Waiting);
        }
        assert_eq!(release.poll(112, false, true), Ready);
    }

    #[test]
    fn hook_restarts_quiet_when_repress_has_already_ended_at_next_poll() {
        let mut release = Release::new(0);
        assert_eq!(release.poll(16, false, true), Waiting);
        release.restart_quiet();
        assert_eq!(release.poll(32, false, true), Waiting);
        assert_eq!(release.poll(48, false, true), Waiting);
        assert_eq!(release.poll(64, false, true), Ready);
    }

    #[test]
    fn focus_input_and_timeout_fail_closed_at_either_phase() {
        assert_eq!(Release::new(0).poll(16, true, false), Cancelled);
        let mut release = Release::new(0);
        assert_eq!(release.poll(16, false, true), Waiting);
        assert_eq!(release.poll(32, false, false), Cancelled);
        assert_eq!(Release::new(0).poll(TIMEOUT_MS, true, true), Cancelled);
    }
}
