use super::{Mode, Questions};
use crate::app::module_windows::overlays::{Button, Card, Content, Input, Overlay};
use ai_win_core::localization::Locale;

impl Questions {
    pub(in crate::island::lightbox) fn draw(
        &self,
        overlay: &Overlay,
        locale: Locale,
    ) -> Result<(), String> {
        let t = |key| locale.text(key).unwrap_or_default();
        let button = |label: &str, primary| Button {
            label: label.into(),
            primary,
            dismiss: false,
        };
        let mut buttons = vec![Button {
            label: t("commandOptions.key.back").into(),
            primary: false,
            dismiss: true,
        }];
        let mut input = None;
        let mut content = Content::Plain;
        let (title, body) = match self.mode {
            Mode::Closed => return Ok(()),
            Mode::Compose => {
                input = Some(Input {
                    placeholder: t("windows.island.question.placeholder").into(),
                    submit_index: 1,
                });
                buttons.push(button(t("windows.island.question.ask"), true));
                (t("windows.island.question.title"), "")
            }
            Mode::PreparationFailed => {
                buttons.push(button(t("windows.common.retry"), true));
                (
                    t("windows.island.question.prepareFailedTitle"),
                    t("windows.island.question.prepareFailedBody"),
                )
            }
            Mode::Preparing => (t("windows.island.question.preparingKeyframes"), ""),
            Mode::Running | Mode::Stopping => {
                if self.mode == Mode::Running {
                    buttons.push(button(t("commandReview.stop"), true));
                }
                content = Content::Markdown;
                (
                    if self.mode == Mode::Stopping {
                        t("pluginRuntime.menu.stopping")
                    } else {
                        t("island.recording.answering")
                    },
                    self.answer.as_str(),
                )
            }
            Mode::Finished => {
                buttons.push(button(t("commandProgress.openInAtd"), true));
                buttons.push(button(t("windows.island.question.askAgain"), false));
                content = Content::Markdown;
                let title = match self.status.as_str() {
                    "failed" => t("windows.island.question.failed"),
                    "stopped" => t("island.recording.stopped"),
                    _ => t("windows.island.question.answer"),
                };
                (title, self.answer.as_str())
            }
        };
        let id = if self.mode == Mode::Compose {
            "capture-question".into()
        } else {
            format!("capture-answer-{}", self.ask_id)
        };
        overlay.present_content(
            Card {
                identity: id,
                title: title.into(),
                body: body.into(),
                buttons,
                compact: false,
                working: matches!(self.mode, Mode::Preparing | Mode::Running | Mode::Stopping),
            },
            460,
            240,
            input,
            content,
        )
    }
}
