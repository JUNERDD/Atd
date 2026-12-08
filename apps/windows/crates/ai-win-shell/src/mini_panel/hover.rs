use std::time::{Duration, Instant};

pub(crate) const COLLAPSE_DELAY: Duration = Duration::from_millis(350);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Mode {
    Tucked,
    Expanded,
    Commands(usize),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Decision {
    Expand,
    Collapse,
}

/// Hover expand/collapse state for the Windows mini panel, aligned with macOS `MiniPanelHover`.
///
/// Entering the tucked pill expands in hover mode unless a tuck/collapse transition latched
/// `suppress_expand`, which clears once the pointer is observed outside the pill. Leaving an
/// expanded or commands card waits `COLLAPSE_DELAY` before collapsing back to tucked.
#[derive(Default)]
pub(crate) struct Hover {
    left_at: Option<Instant>,
    suppress_expand: bool,
}

impl Hover {
    pub(crate) fn reset(&mut self) {
        self.left_at = None;
        self.suppress_expand = false;
    }

    pub(crate) fn on_transition(&mut self, mode: Mode) {
        self.left_at = None;
        self.suppress_expand = mode == Mode::Tucked;
    }

    pub(crate) fn held(&mut self) {
        self.left_at = None;
    }

    pub(crate) fn poll(
        &mut self,
        mode: Mode,
        open_on_hover: bool,
        hovered: bool,
        now: Instant,
    ) -> Option<Decision> {
        if !open_on_hover {
            self.left_at = None;
            if !hovered {
                self.suppress_expand = false;
            }
            return None;
        }
        match mode {
            Mode::Tucked => {
                self.left_at = None;
                if !hovered {
                    self.suppress_expand = false;
                    None
                } else if self.suppress_expand {
                    None
                } else {
                    Some(Decision::Expand)
                }
            }
            Mode::Expanded | Mode::Commands(_) => {
                self.suppress_expand = false;
                if hovered {
                    self.left_at = None;
                    None
                } else {
                    let since = *self.left_at.get_or_insert(now);
                    (now.saturating_duration_since(since) >= COLLAPSE_DELAY)
                        .then_some(Decision::Collapse)
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hover_mode_collapses_expanded_and_commands_after_delay_and_cancels_on_reenter() {
        let mut hover = Hover::default();
        let t0 = Instant::now();
        for mode in [Mode::Expanded, Mode::Commands(0)] {
            hover.on_transition(mode);
            assert_eq!(hover.poll(mode, true, true, t0), None);
            assert_eq!(hover.poll(mode, true, false, t0), None);
            assert_eq!(
                hover.poll(mode, true, false, t0 + Duration::from_millis(200)),
                None
            );
            // Re-entering before COLLAPSE_DELAY cancels collapse and restarts the timer on next leave.
            assert_eq!(
                hover.poll(mode, true, true, t0 + Duration::from_millis(250)),
                None
            );
            let t1 = t0 + Duration::from_millis(300);
            assert_eq!(hover.poll(mode, true, false, t1), None);
            assert_eq!(
                hover.poll(mode, true, false, t1 + Duration::from_millis(349)),
                None
            );
            assert_eq!(
                hover.poll(mode, true, false, t1 + COLLAPSE_DELAY),
                Some(Decision::Collapse)
            );
        }
    }

    #[test]
    fn explicit_tuck_does_not_bounce_open_until_pointer_leaves_and_reenters() {
        let mut hover = Hover::default();
        let t0 = Instant::now();
        hover.on_transition(Mode::Tucked);
        // Cursor still over the shrunk tucked pill must not bounce back to Expanded.
        assert_eq!(hover.poll(Mode::Tucked, true, true, t0), None);
        assert_eq!(
            hover.poll(Mode::Tucked, true, true, t0 + Duration::from_secs(1)),
            None
        );
        // Painting/dragging hold must not clear the tuck guard prematurely.
        hover.held();
        assert_eq!(
            hover.poll(Mode::Tucked, true, true, t0 + Duration::from_secs(2)),
            None
        );
        // Leaving clears the guard; re-entering expands cleanly.
        assert_eq!(
            hover.poll(Mode::Tucked, true, false, t0 + Duration::from_secs(3)),
            None
        );
        assert_eq!(
            hover.poll(Mode::Tucked, true, true, t0 + Duration::from_secs(4)),
            Some(Decision::Expand)
        );
    }

    #[test]
    fn click_mode_never_auto_expands_or_auto_collapses_and_held_pauses_leave_timer() {
        let mut hover = Hover::default();
        let t0 = Instant::now();
        assert_eq!(hover.poll(Mode::Tucked, false, true, t0), None);
        assert_eq!(hover.poll(Mode::Expanded, false, false, t0), None);
        assert_eq!(
            hover.poll(Mode::Expanded, false, false, t0 + Duration::from_secs(5)),
            None
        );
        assert_eq!(
            hover.poll(Mode::Commands(1), false, false, t0 + Duration::from_secs(5)),
            None
        );

        // Edge drag holds open in hover mode by resetting the departure timer.
        assert_eq!(hover.poll(Mode::Expanded, true, false, t0), None);
        hover.held();
        assert_eq!(
            hover.poll(Mode::Expanded, true, false, t0 + COLLAPSE_DELAY),
            None
        );
        assert_eq!(
            hover.poll(
                Mode::Expanded,
                true,
                false,
                t0 + COLLAPSE_DELAY + COLLAPSE_DELAY
            ),
            Some(Decision::Collapse)
        );
        // Reset clears both the leave timer and any tuck bounce guard.
        hover.on_transition(Mode::Tucked);
        assert_eq!(hover.poll(Mode::Tucked, true, true, t0), None);
        hover.reset();
        assert_eq!(
            hover.poll(Mode::Tucked, true, true, t0),
            Some(Decision::Expand)
        );
    }
}
