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
        let words = |en: &'static str, zh: &'static str| {
            if locale == Locale::SimplifiedChinese {
                zh
            } else {
                en
            }
        };
        let button = |en, zh, primary| Button {
            label: words(en, zh).into(),
            dismiss: false,
            primary,
        };

        let controls = |visible: Controls| {
            visible
                .actions()
                .iter()
                .map(|action| match action {
                    Action::Pause => button("Pause", "暂停", false),
                    Action::Resume => button("Resume", "继续", false),
                    Action::AskDiscard => button("Discard", "丢弃", false),
                    Action::Stop => button("Stop", "停止", true),
                    Action::KeepRecording => button("Keep recording", "保留录屏", false),
                    Action::Discard => {
                        button("Discard", "丢弃", visible == Controls::ConfirmDiscard)
                    }
                })
                .collect()
        };

        let (identity, title, body, buttons) = match self {
            Self::Choose(options) => (
                "recording-setup",
                words("Record screen", "录制屏幕"),
                words(
                    "Choose audio for this recording.",
                    "为此次录屏选择声音来源。",
                ),
                vec![
                    if options.microphone {
                        button("Microphone on", "麦克风：开启", false)
                    } else {
                        button("Microphone off", "麦克风：关闭", false)
                    },
                    if options.system {
                        button("System audio on", "系统声音：开启", false)
                    } else {
                        button("System audio off", "系统声音：关闭", false)
                    },
                    button("Cancel", "取消", false),
                    button("Start", "开始", true),
                ],
            ),
            Self::Countdown(seconds) => (
                "recording-countdown",
                words("Recording starts in", "录屏即将开始"),
                match seconds {
                    1 => "1",
                    2 => "2",
                    _ => "3",
                },
                vec![
                    button("Back", "返回", false),
                    button("Cancel", "取消", true),
                ],
            ),
            Self::Live(activity, requested, _) => {
                let (title, body) = match activity.state {
                    State::Starting => (words("Starting recording", "正在准备录屏"), ""),
                    State::Paused => (words("Recording paused", "录屏已暂停"), ""),
                    State::Finishing => (words("Saving recording", "正在保存录屏"), ""),
                    State::Recording(audio) => (
                        words("Recording screen", "正在录屏"),
                        if (requested.microphone && !audio.microphone)
                            || (requested.system && !audio.system)
                        {
                            words("An audio source is disconnected.", "有声音来源已断开。")
                        } else if audio.includes_atd {
                            words("System audio includes Atd.", "系统声音包含 Atd 的声音。")
                        } else if audio.microphone && audio.system {
                            words(
                                "Microphone and system audio are on.",
                                "麦克风和系统声音已开启。",
                            )
                        } else if audio.microphone {
                            words("Microphone is on.", "麦克风已开启。")
                        } else if audio.system {
                            words("System audio is on.", "系统声音已开启。")
                        } else {
                            words("Audio is off.", "声音已关闭。")
                        },
                    ),
                };
                ("recording-live", title, body, controls(activity.controls))
            }
            Self::Discard => (
                "recording-discard",
                words("Discard this recording?", "丢弃此次录屏？"),
                words("The recording will be deleted.", "此次录屏将被删除。"),
                controls(Controls::ConfirmDiscard),
            ),
            Self::Failed(failure) => {
                let body = match failure {
                    Failure::SourceLost => words(
                        "The selected source closed or changed size. Select it again to record.",
                        "所选来源已关闭或改变尺寸。请重新选择来源。",
                    ),
                    Failure::ScreenPermission => words(
                        "Windows no longer allows capture of this source.",
                        "Windows 已阻止捕获此来源。",
                    ),
                    Failure::MicrophonePermission => words(
                        "Windows denied microphone access.",
                        "Windows 已拒绝麦克风访问。",
                    ),
                    Failure::SystemPermission => words(
                        "Windows denied system audio access.",
                        "Windows 已拒绝系统声音访问。",
                    ),
                    Failure::AudioUnavailable => words(
                        "A selected audio source is unavailable.",
                        "所选声音来源不可用。",
                    ),
                    Failure::Encoder => words(
                        "Windows could not encode this recording.",
                        "Windows 无法编码此次录屏。",
                    ),
                    Failure::Storage => {
                        words("The recording could not be saved.", "无法保存此次录屏。")
                    }
                };
                let mut buttons = Vec::new();
                if failure == Failure::MicrophonePermission {
                    buttons.push(button("Microphone settings", "麦克风设置", false));
                }
                buttons.push(button("Close", "关闭", true));
                (
                    "recording-error",
                    words("Recording stopped", "录屏已停止"),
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
            |key| format!("{body} {} {key}", words("Shortcut", "快捷键")),
        );
        Card {
            identity: identity.into(),
            title: title.into(),
            body,
            buttons,
            compact: true,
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
