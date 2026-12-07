use super::on_input_desktop;
use super::{
    Active, Phase, Recorder, Session, State,
    controls::Controls,
    native_hud::{Frame, Hud},
    overlays::{Activity, HEIGHT, View, WIDTH},
};
use crate::capabilities::shell_modules::RendererCall;
use std::time::Instant;

impl Active {
    fn view(&self) -> View {
        let observed = self.worker.state();
        let controls = self
            .intent
            .visible(self.worker.did_start(), observed == State::Finishing);
        let state = match (controls, observed) {
            (Controls::ConfirmDiscard, _) => return View::Discard,
            (Controls::Stopping, _) => State::Finishing,
            (Controls::Paused, _) => State::Paused,
            (Controls::Running, State::Recording(audio)) => State::Recording(audio),
            _ => State::Starting,
        };
        let badge = self
            .badge
            .filter(|(_, until)| Instant::now() < *until)
            .map(|(key, _)| key);
        View::Live(Activity { state, controls }, self.options, badge)
    }
}

impl Session {
    pub(super) fn current(&self, owner: &Recorder) -> bool {
        self.overlay.available()
            && self.capture_life.active()
            && on_input_desktop()
            && self.windows.document(self.token.surface()) == Some(self.token)
            && owner.relay.endpoint().as_ref() == Some(&self.endpoint)
            && self.reply.as_ref().is_none_or(RendererCall::is_active)
    }

    pub(super) fn present(&mut self) -> Result<(), String> {
        let next = match &self.phase {
            Phase::Choice(source) => View::Choose(source.options),
            Phase::Countdown(_, countdown) => {
                View::Countdown(countdown.remaining(Instant::now()).max(1))
            }
            Phase::Ready(source) => View::Live(
                Activity {
                    state: State::Starting,
                    controls: Controls::Starting,
                },
                source.options,
                None,
            ),
            Phase::Active(active) => active.view(),
            Phase::Failed(error) => View::Failed(*error),
        };
        if self.shown == Some(next) {
            return Ok(());
        }
        match next {
            View::Countdown(seconds) => {
                self.show_native(Frame::Countdown(seconds))?;
                self.overlay.hide();
            }
            View::Live(state, options, badge) => {
                let visual = View::Live(state, options, None);
                if !matches!(self.shown, Some(View::Live(old, prior, _)) if old == state && prior == options)
                {
                    self.overlay
                        .present(visual.card(self.windows.locale()), WIDTH, HEIGHT)?;
                }
                if matches!(self.shown, Some(View::Countdown(_))) || badge.is_none() {
                    self.hud.take();
                }
                if let Some(key) = badge.and_then(super::super::hotkeys::recording_key::label) {
                    let _ = self.show_native(Frame::Key(key));
                }
            }
            _ => {
                self.overlay
                    .present(next.card(self.windows.locale()), WIDTH, HEIGHT)?;
                self.hud.take();
            }
        }
        self.shown = Some(next);
        self.repaint = Instant::now();
        Ok(())
    }

    fn show_native(&mut self, frame: Frame) -> Result<(), String> {
        if let Some(hud) = &self.hud {
            hud.present(frame)
        } else {
            let owner = self.windows.owner(self.token.surface())?.hwnd;
            self.hud = Some(Hud::open(owner, self.windows.locale(), frame)?);
            Ok(())
        }
    }

    pub(super) fn presentation_ready(&self) -> bool {
        if matches!(self.shown, Some(View::Countdown(_))) {
            self.hud.as_ref().is_some_and(Hud::ready)
        } else {
            self.overlay.ready()
        }
    }

    pub(super) fn presentation_action(&self) -> Option<usize> {
        if matches!(self.shown, Some(View::Countdown(_))) {
            self.hud.as_ref().and_then(Hud::take_action)
        } else {
            self.overlay.take_action()
        }
    }
}
