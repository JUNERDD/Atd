#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(in crate::capabilities::surfaces::selection) enum Dispatch {
    NoPaste,
    Partial,
    Queued,
}

#[derive(Default)]
pub(super) struct ProgressLedger {
    dispatched: bool,
    pending: bool,
}

impl ProgressLedger {
    pub fn can_dispatch(&self) -> bool {
        !self.pending
    }

    pub fn dispatched(&mut self, dispatch: Dispatch) {
        if dispatch != Dispatch::NoPaste {
            self.dispatched = true;
            self.pending = true;
        }
    }

    pub fn confirm(&mut self) {
        self.pending = false;
    }

    pub fn attempted(&self) -> bool {
        self.dispatched
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requesting_data_does_not_make_an_unconfirmed_block_ready_for_a_second_dispatch() {
        let mut progress = ProgressLedger::default();
        assert!(progress.can_dispatch());
        progress.dispatched(Dispatch::Queued);
        assert!(
            !progress.can_dispatch(),
            "reading staged bytes is only transport"
        );
        assert!(
            progress.attempted(),
            "even a late target may still apply the first block"
        );
        progress.confirm();
        assert!(progress.can_dispatch());
    }

    #[test]
    fn partial_send_has_uncertain_effect_and_never_releases_the_next_block() {
        let mut progress = ProgressLedger::default();
        progress.dispatched(Dispatch::NoPaste);
        assert!(!progress.attempted());
        progress.dispatched(Dispatch::Partial);
        assert!(progress.attempted());
        assert!(!progress.can_dispatch());
    }
}
