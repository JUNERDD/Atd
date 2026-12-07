use super::{
    Phase, Session, State,
    overlays::{HEIGHT, View, WIDTH},
};
use std::time::Instant;

impl Session {
    pub(super) fn present(&mut self) -> Result<(), String> {
        let next = match &self.phase {
            Phase::Choice(source) => View::Choose(source.options),
            Phase::Countdown(_, countdown) => {
                View::Countdown(countdown.remaining(Instant::now()).max(1))
            }
            Phase::Ready(source) => View::Live(State::Starting, source.options, None),
            Phase::Active(active) if active.confirming_discard => View::Discard,
            Phase::Active(active) => View::Live(
                active.worker.state(),
                active.options,
                active
                    .badge
                    .filter(|(_, until)| Instant::now() < *until)
                    .map(|(key, _)| key),
            ),
            Phase::Failed(error) => View::Failed(*error),
        };
        if self.shown != Some(next) {
            self.overlay
                .present(next.card(self.windows.locale()), WIDTH, HEIGHT)?;
            self.shown = Some(next);
            self.repaint = Instant::now();
        }
        Ok(())
    }
}
