use super::{Active, overlays::View, worker::State};
use super::{DeviceResource, Failure, Phase, Recorder, Session, Source, Worker, stop_shortcut};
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

impl Session {
    pub(super) fn start(&mut self, owner: &Recorder, source: Source) {
        let microphone = if source.options.microphone {
            match owner.devices.claim(&[DeviceResource::Microphone]) {
                Ok(lease) => Some(lease),
                Err(_) => {
                    self.phase = Phase::Failed(Failure::AudioUnavailable);
                    return;
                }
            }
        } else {
            None
        };
        self.phase = match Worker::start(
            source.item,
            source.options,
            source.screen,
            microphone,
            owner.wake.clone(),
            self.capture_life.live.clone(),
        ) {
            Ok(worker) => Phase::Active(Active {
                worker,
                options: source.options,
                desired_pause: false,
                confirming_discard: false,
                stop_key: stop_shortcut::StopShortcut::open(self.token),
                badge: None,
            }),
            Err(_) => Phase::Failed(Failure::Encoder),
        };
    }
}
