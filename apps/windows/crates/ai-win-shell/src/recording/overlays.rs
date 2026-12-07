use super::{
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
    Live(State, Options, Option<Accelerator>),
    Discard,
    Failed(Failure),
}

impl View {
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
            Self::Live(state, requested, _) => {
                let (title, body) = match state {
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
                let toggle = if state == State::Paused {
                    button("Resume", "继续", false)
                } else {
                    button("Pause", "暂停", false)
                };
                let buttons = if state == State::Finishing {
                    vec![button("Discard", "丢弃", false)]
                } else {
                    vec![
                        toggle,
                        button("Discard", "丢弃", false),
                        button("Stop", "停止", true),
                    ]
                };
                ("recording-live", title, body, buttons)
            }
            Self::Discard => (
                "recording-discard",
                words("Discard this recording?", "丢弃此次录屏？"),
                words("The recording will be deleted.", "此次录屏将被删除。"),
                vec![
                    button("Keep recording", "保留录屏", false),
                    button("Discard", "丢弃", true),
                ],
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
