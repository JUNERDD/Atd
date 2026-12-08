use super::{
    Active,
    controls::{Effect, ReadyAction},
    media_foundation, on_input_desktop,
    overlays::View,
    worker::State,
};
use super::{DeviceResource, Failure, Phase, Recorder, Session, Source, Worker, stop_shortcut};
use serde_json::{Value, json};
use std::{
    sync::OnceLock,
    time::{Duration, Instant},
};

pub(crate) fn supported() -> bool {
    static AVAILABLE: OnceLock<bool> = OnceLock::new();
    *AVAILABLE.get_or_init(|| {
        media_foundation::Runtime::load()
            .and_then(|runtime| runtime.supports_h264())
            .unwrap_or(false)
    })
}

pub(super) fn outcome(reason: &'static str) -> Value {
    json!({"ok":false,"reason":reason})
}

pub(super) fn active_action(
    active: &mut Active,
    shown: Option<View>,
    action: Option<usize>,
) -> bool {
    let Some(action) = action.and_then(|index| shown.and_then(|view| view.active_action(index)))
    else {
        return true;
    };
    match active.intent.accept(action) {
        Effect::Pause(value) => active.worker.pause(value),
        Effect::Stop => active.worker.stop(),
        Effect::Cancel => {
            active.worker.cancel();
            return false;
        }
    }
    true
}

impl Active {
    /// Keep the accepted shortcut visible briefly while finalization is complete or in progress.
    pub(super) fn poll_shortcut(&mut self) -> bool {
        let ready = self.worker.did_start()
            && !self.intent.confirming()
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
    pub(super) fn step_ready(&mut self, owner: &Recorder, action: Option<usize>) -> bool {
        if !on_input_desktop() {
            return false;
        }
        // The live control generation has painted; dispatch through the rendered action map.
        let live = action.and_then(|index| self.shown.and_then(|view| view.active_action(index)));
        let decision = ReadyAction::resolve(live);
        if decision == ReadyAction::Cancel {
            return false;
        }
        let Phase::Ready(source) = self.replace_phase() else {
            return false;
        };
        self.start(owner, source);
        if decision == ReadyAction::StartPaused
            && let Phase::Active(active) = &mut self.phase
        {
            return active_action(active, self.shown, action);
        }
        true
    }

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
                intent: super::controls::Intent::default(),
                stop_key: stop_shortcut::StopShortcut::open(self.token),
                badge: None,
            }),
            Err(_) => Phase::Failed(Failure::Encoder),
        };
    }

    pub(super) fn replace_phase(&mut self) -> Phase {
        std::mem::replace(&mut self.phase, Phase::Failed(Failure::Encoder))
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        if let Phase::Active(active) = &self.phase {
            active.worker.cancel();
        }
        if let Some(reply) = self.reply.take() {
            reply.complete(Ok(outcome("cancelled")));
        }
        self.overlay.hide();
    }
}
