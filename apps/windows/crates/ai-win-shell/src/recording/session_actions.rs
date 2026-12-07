use super::{Active, overlays::View, worker::State};
use std::time::{Duration, Instant};

pub(super) fn active_action(
    active: &mut Active,
    shown: Option<View>,
    action: Option<usize>,
) -> bool {
    let Some(index) = action else { return true };
    if active.confirming_discard {
        if index == 1 {
            active.worker.cancel();
            return false;
        }
        active.confirming_discard = false;
        active.worker.pause(active.desired_pause);
    } else if matches!(shown, Some(View::Live(State::Finishing, _, _))) {
        if index == 0 {
            active.worker.cancel();
            return false;
        }
    } else {
        match index {
            0 => {
                active.desired_pause = !active.desired_pause;
                active.worker.pause(active.desired_pause);
            }
            1 => {
                active.confirming_discard = true;
                active.worker.pause(true);
            }
            2 => active.worker.stop(),
            _ => {}
        }
    }
    true
}

impl Active {
    /// Keep the accepted shortcut visible briefly while finalization is complete or in progress.
    pub(super) fn poll_shortcut(&mut self) -> bool {
        let ready = self.worker.did_start()
            && !self.confirming_discard
            && self.badge.is_none()
            && self.worker.state() != State::Finishing;
        if let Some(binding) = self.stop_key.take(ready) {
            self.worker.stop();
            self.badge = Some((binding, Instant::now() + Duration::from_millis(900)));
        }
        self.badge.is_some_and(|(_, until)| Instant::now() < until)
    }
}
