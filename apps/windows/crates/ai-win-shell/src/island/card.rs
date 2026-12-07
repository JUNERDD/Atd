use super::{Action, Current, Island, options::Page, review};
use crate::app::module_windows::overlays::{
    ActivityGroup, ActivityRow, Button, Card, Content, Input,
};
use ai_win_core::localization::Locale;
use serde_json::json;

pub(super) struct Presentation {
    pub card: Card,
    pub actions: Vec<Action>,
    pub input: Option<Input>,
    pub height: i32,
    pub content: Content,
    pub locale: Locale,
    pub groups: Vec<ActivityGroup>,
}

impl Presentation {
    pub fn text(&self, key: &str) -> &'static str {
        self.locale.text(key).unwrap_or_default()
    }

    pub fn button(&mut self, label: &str, action: Action, primary: bool, dismiss: bool) {
        self.card.buttons.push(Button {
            label: label.into(),
            primary,
            dismiss,
        });
        self.actions.push(action);
    }

    pub fn row(&mut self, group: &str, name: &str, status: &str, action: Action) {
        let index = self.actions.len();
        self.button(name, action, false, false);
        if self.groups.last().is_none_or(|last| last.title != group) {
            self.groups.push(ActivityGroup {
                title: group.into(),
                rows: vec![],
            });
        }
        if let Some(last) = self.groups.last_mut() {
            last.rows.push(ActivityRow {
                title: name.into(),
                status: status.into(),
                detail: String::new(),
                index,
            });
        }
    }
}

pub(super) fn action_error(owner: &Island) -> &'static str {
    owner
        .windows
        .locale()
        .text("windows.common.actionFailed")
        .unwrap_or("This action could not be completed.")
}

pub(super) fn render(owner: &Island, current: &Current) -> Result<Presentation, String> {
    let state = &current.state;
    let phase = state["phase"].as_str().ok_or("Missing result phase.")?;
    let mut ui = Presentation {
        card: Card {
            identity: format!("{}/{phase}/{}", current.target, current.input_revision),
            title: state["command"].as_str().unwrap_or_default().into(),
            body: String::new(),
            buttons: Vec::new(),
            compact: false,
            working: phase == "working",
        },
        input: None,
        actions: Vec::new(),
        height: 120,
        content: Content::Plain,
        locale: owner.windows.locale(),
        groups: Vec::new(),
    };
    let close = ui.text("commandProgress.close");
    match phase {
        "working" => {
            ui.card.compact = true;
            ui.height = 44;
            if let Some(summary) = state["summary"].as_str() {
                ui.button(summary, Action::event("change"), false, false);
            }
            ui.button(
                ui.text("common.cancel"),
                Action::event("cancel"),
                false,
                true,
            );
        }
        "notice" => {
            ui.card.body = state["message"].as_str().unwrap_or_default().into();
            ui.button(
                ui.text("commandProgress.openInAtd"),
                Action::event("open"),
                true,
                false,
            );
            ui.button(close, Action::event("close"), false, true);
        }
        "answer" if current.option_page.is_none() => render_answer(current, &mut ui)?,
        "compose" => {
            let attach =
                state["attach"] == true && owner.windows.compose_files_available(current.token);
            current.compose.render(&mut ui, attach);
            if !current.compose.removing {
                ui.button(close, Action::event("cancel"), false, true);
            }
        }
        "choose" | "answer" => {
            let review = phase == "answer";
            let page = current.option_page.unwrap_or(Page::All);
            let options = if review {
                &current.review.options
            } else {
                &current.options
            };
            options.rows(&mut ui, page, review);
            ui.height = (116 + 44 * ui.actions.len() as i32).clamp(170, 510);
            if page == Page::All && !review {
                ui.button(
                    ui.text("commandOptions.run"),
                    Action::RunOptions(false),
                    true,
                    false,
                );
                ui.button(close, Action::event("cancel"), false, true);
            } else {
                let back = if page == Page::All {
                    None
                } else {
                    Some(Page::All)
                };
                ui.button(
                    ui.text("commandOptions.key.back"),
                    Action::Back(back),
                    true,
                    true,
                );
            }
            ui.content = Content::Activity(std::mem::take(&mut ui.groups));
        }
        _ => return Err("Unknown command result phase.".into()),
    }
    Ok(ui)
}

fn render_answer(current: &Current, ui: &mut Presentation) -> Result<(), String> {
    let state = &current.state;
    ui.card.body = state["answer"].as_str().unwrap_or_default().into();
    ui.height = if ui.card.body.chars().count() > 200 {
        300
    } else {
        136
    };
    let streaming = state["streaming"] == true;
    let review_state = &state["review"];
    if streaming {
        ui.content = Content::Markdown;
        ui.button(
            ui.text("commandReview.stop"),
            Action::event("stop"),
            false,
            false,
        );
    } else if review_state.is_object() {
        review::render(ui, &current.review, state, current.awaiting)?;
    } else {
        ui.content = Content::Markdown;
    }
    if !matches!(ui.content, Content::Review { .. })
        && let Some(note) = state["note"].as_str()
    {
        ui.card.body.push_str("\n\n");
        ui.card.body.push_str(note);
    }
    ui.button(
        ui.text("commandProgress.openInAtd"),
        Action::event("open"),
        false,
        false,
    );
    if current.write.is_none()
        && !streaming
        && review::answer_is_kept(review_state)
        && state["answer"].as_str().is_some_and(|s| !s.is_empty())
    {
        let writable = super::super::selection::write_availability(current.token, &current.target);
        ui.button(
            ui.text("commandProgress.copy"),
            Action::Copy,
            writable.is_none(),
            false,
        );
        if let Some((_, replaces)) = writable {
            ui.button(
                ui.text("commandProgress.insert"),
                Action::Write(false),
                !replaces,
                false,
            );
            if replaces {
                ui.button(
                    ui.text("commandProgress.replace"),
                    Action::Write(true),
                    true,
                    false,
                );
            }
        }
    }
    ui.button(
        ui.text("commandProgress.close"),
        Action::event(if streaming { "cancel" } else { "close" }),
        false,
        true,
    );
    Ok(())
}

impl Island {
    pub(super) fn draw_working(&self, c: &mut Current) -> Result<(), String> {
        c.state = json!({"phase":"working","command":c.state["command"]});
        c.option_page = None;
        self.draw(c)
    }
}
