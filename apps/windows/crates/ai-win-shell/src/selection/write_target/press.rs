use super::{Failure, Position};
use std::sync::atomic::{AtomicU8, Ordering};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(in crate::capabilities::surfaces::selection) struct EditSnapshot {
    pub(super) child: usize,
    pub(super) thread: u32,
    pub(super) position: Position,
}

impl EditSnapshot {
    pub(in crate::capabilities::surfaces::selection) fn replaces(self) -> bool {
        self.position.start != self.position.end
    }

    pub(in crate::capabilities::surfaces::selection) fn handle(self) -> usize {
        self.child
    }
}

const PENDING: u8 = 0;
const STARTED: u8 = 1;
const CHANGED: u8 = 2;

pub(in crate::capabilities::surfaces::selection) struct PressField {
    snapshot: EditSnapshot,
    state: AtomicU8,
}

impl PressField {
    pub(in crate::capabilities::surfaces::selection) fn new(snapshot: EditSnapshot) -> Self {
        Self {
            snapshot,
            state: AtomicU8::new(PENDING),
        }
    }

    pub(in crate::capabilities::surfaces::selection) fn handle(&self) -> usize {
        self.snapshot.handle()
    }

    pub(in crate::capabilities::surfaces::selection) fn changed(&self) {
        self.state.store(CHANGED, Ordering::Release);
    }

    pub(in crate::capabilities::surfaces::selection) fn selection_changed(&self) {
        let _ = self
            .state
            .compare_exchange(PENDING, CHANGED, Ordering::AcqRel, Ordering::Acquire);
    }

    pub(in crate::capabilities::surfaces::selection) fn live(&self) -> Result<(), Failure> {
        (self.state.load(Ordering::Acquire) != CHANGED)
            .then_some(())
            .ok_or(Failure::TargetChanged)
    }

    pub(in crate::capabilities::surfaces::selection) fn verify(
        &self,
        current: EditSnapshot,
    ) -> Result<(), Failure> {
        if current != self.snapshot {
            self.changed();
        }
        self.live()
    }

    pub(super) fn begin(&self, current: EditSnapshot) -> Result<(), Failure> {
        self.verify(current)?;
        self.state
            .compare_exchange(PENDING, STARTED, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| ())
            .map_err(|_| Failure::TargetChanged)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(child: usize, start: u32, end: u32) -> EditSnapshot {
        EditSnapshot {
            child,
            thread: 7,
            position: Position::new(start, end, 20).unwrap(),
        }
    }

    #[test]
    fn press_refuses_another_selection_in_the_same_edit_before_beginning() {
        let original = sample(41, 3, 7);
        let press = PressField::new(original);
        assert_eq!(press.verify(sample(41, 9, 13)), Err(Failure::TargetChanged));
        assert_eq!(press.begin(original), Err(Failure::TargetChanged));
    }

    #[test]
    fn press_refuses_child_replacement_even_if_positions_match_and_handle_is_reused() {
        let original = sample(41, 3, 7);
        let different_child = PressField::new(original);
        assert_eq!(
            different_child.begin(sample(42, 3, 7)),
            Err(Failure::TargetChanged)
        );
        let reused_child = PressField::new(original);
        reused_child.changed();
        assert_eq!(reused_child.begin(original), Err(Failure::TargetChanged));
    }

    #[test]
    fn unchanged_press_starts_once_and_own_progress_does_not_revoke_it() {
        let original = sample(41, 3, 7);
        let press = PressField::new(original);
        assert_eq!(press.verify(original), Ok(()));
        assert_eq!(press.begin(original), Ok(()));
        press.selection_changed();
        assert_eq!(press.live(), Ok(()));
        assert_eq!(press.begin(original), Err(Failure::TargetChanged));
        press.changed();
        assert_eq!(press.live(), Err(Failure::TargetChanged));
    }

    #[test]
    fn selection_event_before_first_write_revokes_even_if_the_positions_return() {
        let original = sample(41, 3, 7);
        let press = PressField::new(original);
        press.selection_changed();
        assert_eq!(press.begin(original), Err(Failure::TargetChanged));
    }
}
