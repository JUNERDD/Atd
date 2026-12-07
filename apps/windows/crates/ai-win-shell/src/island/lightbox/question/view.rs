use super::{Mode, Questions};
use crate::app::module_windows::overlays::{Button, Card, Content, Input, Overlay};
use ai_win_core::localization::Locale;

impl Questions {
    pub(in crate::capabilities::surfaces::island::lightbox) fn draw(
        &self,
        overlay: &Overlay,
        locale: Locale,
    ) -> Result<(), String> {
        let t = |en, zh| {
            if locale == Locale::SimplifiedChinese {
                zh
            } else {
                en
            }
        };
        let button = |label: &str, primary| Button {
            label: label.into(),
            primary,
            dismiss: false,
        };
        let mut buttons = vec![Button {
            label: t("Back", "返回").into(),
            primary: false,
            dismiss: true,
        }];
        let mut input = None;
        let mut content = Content::Plain;
        let (title, body) = match self.mode {
            Mode::Closed => return Ok(()),
            Mode::Compose => {
                input = Some(Input {
                    placeholder: t(
                        "Enter a question about this result",
                        "输入有关这个结果的问题",
                    )
                    .into(),
                    submit_index: 1,
                });
                buttons.push(button(t("Ask", "提问"), true));
                (t("Ask about capture", "询问截图或录屏"), "")
            }
            Mode::PreparationFailed => {
                buttons.push(button(t("Retry", "重试"), true));
                (
                    t("Could not prepare the question", "未能准备问题"),
                    t(
                        "Check that the capture and local service are available.",
                        "请检查截图或录屏以及本地服务是否可用。",
                    ),
                )
            }
            Mode::Preparing => (t("Preparing keyframes…", "正在准备关键帧…"), ""),
            Mode::Running | Mode::Stopping => {
                if self.mode == Mode::Running {
                    buttons.push(button(t("Stop", "停止"), true));
                }
                content = Content::Markdown;
                (
                    if self.mode == Mode::Stopping {
                        t("Stopping…", "正在停止…")
                    } else {
                        t("Answering…", "正在回答…")
                    },
                    self.answer.as_str(),
                )
            }
            Mode::Finished => {
                buttons.push(button(t("Open in Atd", "在 Atd 中打开"), true));
                buttons.push(button(t("Ask again", "再次提问"), false));
                content = Content::Markdown;
                let title = match self.status.as_str() {
                    "failed" => t("Question failed", "提问失败"),
                    "stopped" => t("Stopped", "已停止"),
                    _ => t("Answer", "回答"),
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
            },
            460,
            240,
            input,
            content,
        )
    }
}
