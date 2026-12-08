#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Controls {
    Starting,
    Running,
    Paused,
    Stopping,
    ConfirmDiscard,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Action {
    Pause,
    Resume,
    AskDiscard,
    Stop,
    KeepRecording,
    Discard,
}

impl Controls {
    pub fn actions(self) -> &'static [Action] {
        use Action::*;
        match self {
            Self::Starting | Self::Running => &[Pause, AskDiscard, Stop],
            Self::Paused => &[Resume, AskDiscard, Stop],
            Self::Stopping => &[Discard],
            Self::ConfirmDiscard => &[KeepRecording, Discard],
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum ReadyAction {
    Start,
    StartPaused,
    Cancel,
}

impl ReadyAction {
    pub fn resolve(action: Option<Action>) -> Self {
        match action {
            None | Some(Action::Resume | Action::KeepRecording) => Self::Start,
            Some(Action::Pause) => Self::StartPaused,
            Some(Action::AskDiscard | Action::Stop | Action::Discard) => Self::Cancel,
        }
    }
}

#[derive(Default)]
pub(super) struct Intent {
    paused: bool,
    confirming: bool,
}

#[derive(Debug, Eq, PartialEq)]
pub(super) enum Effect {
    Pause(bool),
    Stop,
    Cancel,
}

impl Intent {
    pub fn confirming(&self) -> bool {
        self.confirming
    }

    pub fn visible(&self, started: bool, stopping: bool) -> Controls {
        if stopping {
            Controls::Stopping
        } else if self.confirming {
            Controls::ConfirmDiscard
        } else if self.paused {
            Controls::Paused
        } else if !started {
            Controls::Starting
        } else {
            Controls::Running
        }
    }

    pub fn accept(&mut self, action: Action) -> Effect {
        match action {
            Action::Pause | Action::Resume => {
                self.paused = action == Action::Pause;
                Effect::Pause(self.paused)
            }
            Action::AskDiscard => {
                self.confirming = true;
                Effect::Pause(true)
            }
            Action::KeepRecording => {
                self.confirming = false;
                Effect::Pause(self.paused)
            }
            Action::Stop => Effect::Stop,
            Action::Discard => Effect::Cancel,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn busy_controls_render_and_dispatch_the_same_resume_and_stop_actions() {
        let mut intent = Intent::default();
        assert_eq!(
            intent.visible(false, false).actions(),
            Controls::Running.actions()
        );

        let busy = intent.visible(true, false);
        assert_eq!(busy.actions()[0], Action::Pause);
        assert_eq!(intent.accept(busy.actions()[0]), Effect::Pause(true));
        let pause_requested = intent.visible(true, false);
        assert_eq!(pause_requested.actions()[0], Action::Resume);
        assert_eq!(intent.visible(false, false).actions()[0], Action::Resume);
        assert_eq!(
            intent.accept(pause_requested.actions()[0]),
            Effect::Pause(false)
        );
        assert_eq!(intent.visible(true, false).actions()[0], Action::Pause);

        let stop = intent.visible(true, false).actions()[2];
        assert_eq!(intent.accept(stop), Effect::Stop);
        assert_eq!(intent.visible(true, true).actions(), &[Action::Discard]);
    }

    #[test]
    fn cancelling_the_discard_prompt_restores_the_requested_run_state() {
        let mut intent = Intent::default();
        for paused in [false, true] {
            if paused {
                assert_eq!(intent.accept(Action::Pause), Effect::Pause(true));
            }
            let before = intent.visible(true, false);
            assert_eq!(intent.accept(before.actions()[1]), Effect::Pause(true));
            let confirm = intent.visible(true, false);
            assert_eq!(confirm, Controls::ConfirmDiscard);
            assert_eq!(intent.accept(confirm.actions()[0]), Effect::Pause(paused));
            assert_eq!(intent.visible(true, false), before);
        }
    }

    #[test]
    fn ready_phase_maps_starting_bar_buttons_to_pause_or_cancel_instead_of_setup() {
        let starting = Controls::Starting.actions();
        assert_eq!(starting, &[Action::Pause, Action::AskDiscard, Action::Stop]);
        assert_eq!(ReadyAction::resolve(None), ReadyAction::Start);
        assert_eq!(
            ReadyAction::resolve(starting.first().copied()),
            ReadyAction::StartPaused
        );
        assert_eq!(
            ReadyAction::resolve(starting.get(1).copied()),
            ReadyAction::Cancel
        );
        assert_eq!(
            ReadyAction::resolve(starting.get(2).copied()),
            ReadyAction::Cancel
        );

        let mut intent = Intent::default();
        assert_eq!(intent.accept(starting[0]), Effect::Pause(true));
        assert_eq!(intent.visible(false, false), Controls::Paused);
    }
}
