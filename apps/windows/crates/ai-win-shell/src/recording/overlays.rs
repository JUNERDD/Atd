use super::{
    controls::{Action, Controls},
    wasapi_audio::Options,
    worker::{Failure, State},
};
use crate::app::module_windows::overlays::{Button, Card};
use ai_win_core::{hotkeys::Accelerator, localization::Locale};

pub(super) const WIDTH: i32 = 390;
pub(super) const HEIGHT: i32 = 144;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum View {
    Choose(Options),
    Countdown(u8),
    Live(Activity, Options, Option<Accelerator>),
    Discard,
    Failed(Failure),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Activity {
    pub state: State,
    pub controls: Controls,
}

impl View {
    pub fn active_action(self, index: usize) -> Option<Action> {
        let visible = match self {
            Self::Live(activity, _, _) => activity.controls,
            Self::Discard => Controls::ConfirmDiscard,
            _ => return None,
        };
        visible.actions().get(index).copied()
    }

    pub fn card(self, locale: Locale) -> Card {
        let words = |key| locale.text(key).unwrap_or_default();
        let button = |key, primary| Button {
            label: words(key).into(),
            dismiss: false,
            primary,
        };

        let controls = |visible: Controls| {
            visible
                .actions()
                .iter()
                .map(|action| match action {
                    Action::Pause => button("island.recording.pause", false),
                    Action::Resume => button("island.recording.resume", false),
                    Action::AskDiscard => button("windows.common.discard", false),
                    Action::Stop => button("island.recording.stop", true),
                    Action::KeepRecording => button("windows.recording.keepRecording", false),
                    Action::Discard => button(
                        "windows.common.discard",
                        visible == Controls::ConfirmDiscard,
                    ),
                })
                .collect()
        };

        let (identity, title, body, buttons) = match self {
            Self::Choose(options) => (
                "recording-setup",
                words("windows.recording.title"),
                words("windows.recording.chooseAudio"),
                vec![
                    button(
                        if options.microphone {
                            "windows.recording.micOn"
                        } else {
                            "windows.recording.micOff"
                        },
                        false,
                    ),
                    button(
                        if options.system {
                            "windows.recording.systemOn"
                        } else {
                            "windows.recording.systemOff"
                        },
                        false,
                    ),
                    button("common.cancel", false),
                    button("windows.recording.start", true),
                ],
            ),
            Self::Countdown(seconds) => (
                "recording-countdown",
                words("windows.recording.startsIn"),
                match seconds {
                    1 => "1",
                    2 => "2",
                    _ => "3",
                },
                vec![
                    button("commandOptions.key.back", false),
                    button("common.cancel", true),
                ],
            ),
            Self::Live(activity, requested, _) => {
                let (title, body) = match activity.state {
                    State::Starting => (words("windows.recording.starting"), ""),
                    State::Paused => (words("windows.recording.paused"), ""),
                    State::Finishing => (words("windows.recording.finishing"), ""),
                    State::Recording(audio) => (
                        words("windows.recording.live"),
                        if (requested.microphone && !audio.microphone)
                            || (requested.system && !audio.system)
                        {
                            words("windows.recording.audio.disconnected")
                        } else if audio.includes_atd {
                            words("windows.recording.audio.includesAtd")
                        } else if audio.microphone && audio.system {
                            words("windows.recording.audio.bothOn")
                        } else if audio.microphone {
                            words("windows.recording.audio.micOn")
                        } else if audio.system {
                            words("windows.recording.audio.systemOn")
                        } else {
                            words("windows.recording.audio.off")
                        },
                    ),
                };
                ("recording-live", title, body, controls(activity.controls))
            }
            Self::Discard => (
                "recording-discard",
                words("windows.recording.discardTitle"),
                words("windows.recording.discardBody"),
                controls(Controls::ConfirmDiscard),
            ),
            Self::Failed(failure) => {
                let body = match failure {
                    Failure::SourceLost => words("windows.recording.failed.sourceLost"),
                    Failure::ScreenPermission => words("windows.recording.failed.screenPermission"),
                    Failure::MicrophonePermission => {
                        words("windows.recording.failed.micPermission")
                    }
                    Failure::SystemPermission => words("windows.recording.failed.systemPermission"),
                    Failure::AudioUnavailable => words("windows.recording.failed.audioUnavailable"),
                    Failure::Encoder => words("windows.recording.failed.encoder"),
                    Failure::Storage => words("windows.recording.failed.storage"),
                };
                let mut buttons = Vec::new();
                if failure == Failure::MicrophonePermission {
                    buttons.push(button("windows.recording.micSettings", false));
                }
                buttons.push(button("commandProgress.close", true));
                (
                    "recording-error",
                    words("windows.recording.stoppedTitle"),
                    body,
                    buttons,
                )
            }
        };
        let badge = match self {
            Self::Live(_, _, Some(key)) => super::super::hotkeys::recording_key::label(key),
            _ => None,
        };
        let body = badge.map_or_else(
            || body.to_owned(),
            |key| format!("{body} {} {key}", words("windows.recording.shortcut")),
        );
        Card {
            identity: identity.into(),
            title: title.into(),
            body,
            buttons,
            compact: true,
            working: false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_recording_card_labels_match_the_accepted_action_in_both_languages() {
        let view =
            |state, controls| View::Live(Activity { state, controls }, Options::default(), None);
        let starting = view(State::Starting, Controls::Starting);
        let running = view(State::Recording(Default::default()), Controls::Running);
        let paused = view(State::Recording(Default::default()), Controls::Paused);
        let stopping = view(State::Recording(Default::default()), Controls::Stopping);
        for (locale, pause, resume, stop, discard, keep) in [
            (
                Locale::English,
                "Pause",
                "Resume",
                "Stop",
                "Discard",
                "Keep recording",
            ),
            (
                Locale::SimplifiedChinese,
                "暂停",
                "继续",
                "停止",
                "丢弃",
                "保留录屏",
            ),
        ] {
            for visible in [starting, running] {
                let card = visible.card(locale);
                assert_eq!(card.buttons.len(), 3);
                assert_eq!(card.buttons[0].label, pause);
                assert_eq!(card.buttons[2].label, stop);
                assert!(card.buttons[2].primary);
                assert_eq!(visible.active_action(0), Some(Action::Pause));
                assert_eq!(visible.active_action(2), Some(Action::Stop));
            }
            assert_eq!(paused.card(locale).buttons[0].label, resume);
            assert_eq!(paused.active_action(0), Some(Action::Resume));
            assert_eq!(stopping.card(locale).buttons[0].label, discard);
            assert_eq!(stopping.active_action(0), Some(Action::Discard));
            assert_eq!(View::Discard.card(locale).buttons[0].label, keep);
            assert_eq!(View::Discard.active_action(0), Some(Action::KeepRecording));
        }
    }
}
