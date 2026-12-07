//! A result remains in capture recovery until its own overlay acknowledges the first paint.
use std::{
    cell::Cell,
    rc::{Rc, Weak},
    time::{Duration, Instant},
};

pub(crate) trait Surface {
    fn available(&self) -> bool;
    fn painted(&self) -> bool;
    fn dismiss(&self);
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum State {
    Waiting,
    Presented,
    Cancelled,
}

pub(crate) struct Gate(Rc<Cell<State>>);

impl Gate {
    pub(crate) fn state(&self) -> State {
        self.0.get()
    }
}

pub(crate) struct Receipt<S: Surface> {
    surface: Weak<S>,
    state: Rc<Cell<State>>,
    deadline: Instant,
}

impl<S: Surface> Receipt<S> {
    pub(crate) fn new(surface: &Rc<S>, now: Instant) -> (Self, Gate) {
        let state = Rc::new(Cell::new(State::Waiting));
        (
            Self {
                surface: Rc::downgrade(surface),
                state: state.clone(),
                deadline: now + Duration::from_secs(4),
            },
            Gate(state),
        )
    }

    pub(crate) fn poll(&mut self, now: Instant) -> Option<bool> {
        if let Some(surface) = self.surface.upgrade().filter(|s| s.available()) {
            if surface.painted() {
                self.state.set(State::Presented);
                return Some(true);
            }
            if now < self.deadline {
                return None;
            }
        }
        self.cancel();
        Some(false)
    }

    fn cancel(&self) {
        if self.state.get() == State::Waiting {
            self.state.set(State::Cancelled);
            if let Some(surface) = self.surface.upgrade() {
                surface.dismiss();
            }
        }
    }
}

impl<S: Surface> Drop for Receipt<S> {
    fn drop(&mut self) {
        self.cancel();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Card {
        failed: Cell<bool>,
        painted: Cell<bool>,
        dismissed: Cell<bool>,
    }
    impl Surface for Card {
        fn available(&self) -> bool {
            !self.failed.get() && !self.dismissed.get()
        }
        fn painted(&self) -> bool {
            self.painted.get()
        }
        fn dismiss(&self) {
            self.dismissed.set(true);
        }
    }

    #[test]
    fn delayed_paint_releases_delivery_and_enables_actions_on_that_card() {
        let now = Instant::now();
        let card = Rc::new(Card::default());
        let (mut receipt, gate) = Receipt::new(&card, now);
        assert_eq!(receipt.poll(now), None);
        assert_eq!(gate.state(), State::Waiting);
        card.painted.set(true);
        assert_eq!(receipt.poll(now + Duration::from_secs(2)), Some(true));
        drop(receipt);
        assert_eq!(gate.state(), State::Presented);
        assert!(!card.dismissed.get());
    }

    #[test]
    fn failed_timed_out_and_cancelled_cards_dismiss_only_the_original_surface() {
        let now = Instant::now();
        for (fail, timeout) in [(true, false), (false, true), (false, false)] {
            let card = Rc::new(Card::default());
            let (mut receipt, gate) = Receipt::new(&card, now);
            assert_eq!(receipt.poll(now), None);
            card.failed.set(fail);
            if fail || timeout {
                let elapsed = if timeout { 4 } else { 1 };
                assert_eq!(
                    receipt.poll(now + Duration::from_secs(elapsed)),
                    Some(false)
                );
            }
            drop(receipt);
            assert_eq!(gate.state(), State::Cancelled);
            assert!(card.dismissed.get());
            card.painted.set(true);
            assert!(!card.available());
        }
    }
}
