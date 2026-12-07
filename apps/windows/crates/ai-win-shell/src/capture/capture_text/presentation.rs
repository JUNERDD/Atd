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
    let t = |key| locale.text(key).unwrap_or_default();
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
    let working = matches!(view, View::Answer { update, .. } if update.state == State::Working);
    let (title, body, height, input, content) = match view {
        View::Compose {
            reading,
            commands,
            page,
        } => {
            button(t("selectionToolbar.ask"), Action::Ask, true);
            if reading.bounds.is_some() {
                for command in commands.iter().skip(page * 8).take(8) {
                    button(&command.name, Action::Run(command.id.clone()), false);
                }
                if page > 0 {
                    button(
                        t("windows.common.previousPage"),
                        Action::CommandPage(page - 1),
                        false,
                    );
                }
                if (page + 1) * 8 < commands.len() {
                    button(
                        t("windows.common.nextPage"),
                        Action::CommandPage(page + 1),
                        false,
                    );
                }
            }
            button(t("common.cancel"), Action::Cancel, false);
            let body = if reading.bounds.is_some() {
                let excerpt: String = reading.text.chars().take(180).collect();
                let units = reading.text.chars().count().to_string();
                let intro = t("windows.capture.text.sendsWithSelection").replace("%@", &units);
                format!("{intro}\n\n{excerpt}")
            } else {
                t("windows.capture.text.sendsWhole").into()
            };
            (
                t("windows.capture.text.askTitle"),
                body,
                if commands.len() > 4 { 370 } else { 300 },
                Some(Input {
                    submit_index: 0,
                    placeholder: t("windows.capture.text.askPlaceholder").into(),
                }),
                Content::Plain,
            )
        }
        View::Importing => {
            button(t("common.cancel"), Action::Cancel, false);
            (
                t("windows.capture.text.preparing"),
                String::new(),
                150,
                None,
                Content::Plain,
            )
        }
        View::Answer { update, stopping } => {
            if update.state == State::Working && !stopping {
                button(t("commandReview.stop"), Action::Stop, true);
            }
            if update.state == State::Done {
                if !update.marks.is_empty() {
                    button(t("captureText.action.apply"), Action::Apply, true);
                }
                if update.output == "copy" && !update.text.is_empty() {
                    button(t("windows.capture.text.copyAnswer"), Action::Copy, true);
                }
            }
            if update.state != State::Working
                && let Some((version, count)) = update.versions
            {
                if version > 1 {
                    button(
                        t("windows.common.previousVersion"),
                        Action::Version(version - 1),
                        false,
                    );
                }
                if version < count {
                    button(
                        t("windows.common.nextVersion"),
                        Action::Version(version + 1),
                        false,
                    );
                }
                button(t("commandReview.regenerate"), Action::Regenerate, false);
                button(t("windows.island.review.adjust"), Action::Adjust, false);
            }
            button(t("commandProgress.openInAtd"), Action::Open, false);
            button(t("commandProgress.close"), Action::Cancel, false);
            let title = match update.state {
                State::Working if stopping => t("pluginRuntime.menu.stopping"),
                State::Working => t("windows.capture.text.reading"),
                State::Done => t("windows.capture.text.answerTitle"),
                State::Stopped => t("captureText.note.stopped"),
                State::Failed => t("windows.capture.text.failedTitle"),
            };
            let body = update.text.clone();
            let height = if body.is_empty() { 165 } else { 390 };
            (title, body, height, None, Content::Markdown)
        }
        View::Adjust(update) => {
            button(
                t("windows.capture.text.sendAdjustment"),
                Action::SendAdjust,
                true,
            );
            button(t("commandProgress.close"), Action::Cancel, false);
            (
                t("windows.capture.text.adjustTitle"),
                update.text.clone(),
                350,
                Some(Input {
                    submit_index: 0,
                    placeholder: t("windows.capture.text.adjustPlaceholder").into(),
                }),
                Content::Markdown,
            )
        }
        View::Failure(message) => {
            button(t("commandProgress.close"), Action::Cancel, false);
            (
                t("windows.capture.text.unavailableTitle"),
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
            working,
            buttons,
        },
        520,
        height,
        input,
        content,
    )?;
    Ok(actions)
}
