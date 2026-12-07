use super::{
    Reading,
    result::{State, Update},
};
use crate::app::module_windows::overlays::{Button, Card, Content, Input, Overlay};
use ai_win_core::localization::Locale;

#[derive(Clone)]
pub(super) struct Command {
    pub(super) id: String,
    pub(super) name: String,
}

#[derive(Clone)]
pub(super) enum Action {
    Ask,
    Run(String),
    CommandPage(usize),
    Adjust,
    SendAdjust,
    Regenerate,
    Version(u64),
    Cancel,
    Stop,
    Open,
    Apply,
    Copy,
}

pub(super) enum View<'a> {
    Compose {
        reading: &'a Reading,
        commands: &'a [Command],
        page: usize,
    },
    Importing,
    Answer {
        update: &'a Update,
        stopping: bool,
    },
    Adjust(&'a Update),
    Failure(&'a str),
}

pub(super) fn render(
    overlay: &Overlay,
    identity: &str,
    locale: Locale,
    view: View<'_>,
) -> Result<Vec<Action>, String> {
    let scoped = |en: &'static str, zh: &'static str| localized(locale, en, zh);
    let mut buttons = Vec::new();
    let mut actions = Vec::new();
    let mut button = |label: &str, action: Action, primary| {
        buttons.push(Button {
            label: label.to_owned(),
            dismiss: matches!(action, Action::Cancel | Action::Open),
            primary,
        });
        actions.push(action);
    };
    let (title, body, height, input, content) = match view {
        View::Compose {
            reading,
            commands,
            page,
        } => {
            button(scoped("Ask Atd", "问 Atd"), Action::Ask, true);
            if reading.bounds.is_some() {
                for command in commands.iter().skip(page * 8).take(8) {
                    button(&command.name, Action::Run(command.id.clone()), false);
                }
                if page > 0 {
                    button(
                        scoped("Previous", "上一页"),
                        Action::CommandPage(page - 1),
                        false,
                    );
                }
                if (page + 1) * 8 < commands.len() {
                    button(
                        scoped("Next", "下一页"),
                        Action::CommandPage(page + 1),
                        false,
                    );
                }
            }
            button(scoped("Cancel", "取消"), Action::Cancel, false);
            let body = if reading.bounds.is_some() {
                let excerpt: String = reading.text.chars().take(180).collect();
                let units = reading.text.chars().count();
                if locale == Locale::SimplifiedChinese {
                    format!("发送所选的 {units} 个字符，以及编辑和遮挡后的整张截图。\n\n{excerpt}")
                } else {
                    format!(
                        "Sends {units} selected characters and the whole edited screenshot, including its redactions.\n\n{excerpt}"
                    )
                }
            } else {
                scoped(
                    "Sends the whole edited screenshot, including its redactions.",
                    "发送编辑和遮挡后的整张截图。",
                )
                .into()
            };
            (
                scoped("Ask about this screenshot", "询问这张截图"),
                body,
                if commands.len() > 4 { 370 } else { 300 },
                Some(Input {
                    submit_index: 0,
                    placeholder: scoped("Ask a question", "输入问题").into(),
                }),
                Content::Plain,
            )
        }
        View::Importing => {
            button(scoped("Cancel", "取消"), Action::Cancel, false);
            (
                scoped("Preparing screenshot…", "正在准备截图…"),
                String::new(),
                150,
                None,
                Content::Plain,
            )
        }
        View::Answer { update, stopping } => {
            if update.state == State::Working && !stopping {
                button(scoped("Stop", "停止"), Action::Stop, true);
            }
            if update.state == State::Done {
                if !update.marks.is_empty() {
                    button(
                        scoped("Apply to screenshot", "应用到截图"),
                        Action::Apply,
                        true,
                    );
                }
                if update.output == "copy" && !update.text.is_empty() {
                    button(scoped("Copy answer", "复制回答"), Action::Copy, true);
                }
            }
            if update.state != State::Working
                && let Some((version, count)) = update.versions
            {
                if version > 1 {
                    button(
                        scoped("Previous", "上一版"),
                        Action::Version(version - 1),
                        false,
                    );
                }
                if version < count {
                    button(
                        scoped("Next", "下一版"),
                        Action::Version(version + 1),
                        false,
                    );
                }
                button(scoped("Regenerate", "重新生成"), Action::Regenerate, false);
                button(scoped("Adjust", "调整"), Action::Adjust, false);
            }
            button(scoped("Open in Atd", "在 Atd 中打开"), Action::Open, false);
            button(scoped("Close", "关闭"), Action::Cancel, false);
            let title = match update.state {
                State::Working if stopping => scoped("Stopping…", "正在停止…"),
                State::Working => scoped("Reading the screenshot…", "正在读取截图…"),
                State::Done => scoped("Screenshot answer", "截图回答"),
                State::Stopped => scoped("Stopped", "已停止"),
                State::Failed => scoped("The screenshot task failed", "截图任务失败"),
            };
            let body = update.text.clone();
            let height = if body.is_empty() { 165 } else { 390 };
            (title, body, height, None, Content::Markdown)
        }
        View::Adjust(update) => {
            button(
                scoped("Send adjustment", "发送调整"),
                Action::SendAdjust,
                true,
            );
            button(scoped("Close", "关闭"), Action::Cancel, false);
            (
                scoped("Adjust the screenshot answer", "调整截图回答"),
                update.text.clone(),
                350,
                Some(Input {
                    submit_index: 0,
                    placeholder: scoped("What should change?", "想修改什么？").into(),
                }),
                Content::Markdown,
            )
        }
        View::Failure(message) => {
            button(scoped("Close", "关闭"), Action::Cancel, false);
            (
                scoped("Screenshot task unavailable", "截图任务不可用"),
                message.chars().take(400).collect(),
                185,
                None,
                Content::Plain,
            )
        }
    };
    overlay.present_content(
        Card {
            identity: identity.to_owned(),
            title: title.to_owned(),
            body,
            compact: false,
            buttons,
        },
        520,
        height,
        input,
        content,
    )?;
    Ok(actions)
}

fn localized<'a>(locale: Locale, en: &'a str, zh: &'a str) -> &'a str {
    if locale == Locale::SimplifiedChinese {
        zh
    } else {
        en
    }
}
