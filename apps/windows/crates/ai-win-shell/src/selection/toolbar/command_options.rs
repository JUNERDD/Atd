use super::{Choice, Phase, Presented, Settings, Toolbar};
use crate::{
    app::module_windows::overlays::Button,
    capabilities::surfaces::{
        island::command_options::{self, Menu, Outcome},
        selection,
    },
};
use ai_win_core::{capabilities::surfaces::DocumentToken, localization::Locale};
use serde_json::json;

pub(super) enum Route {
    Keep,
    Close,
    Capture(Choice),
}

impl Toolbar {
    pub(super) fn append_commands(
        &self,
        config: &Settings,
        panel: DocumentToken,
        choices: &mut Vec<Choice>,
        buttons: &mut Vec<Button>,
    ) {
        for command in &config.commands {
            choices.push(Choice::Run(command.id.clone()));
            buttons.push(Button {
                label: command.label.clone(),
                dismiss: false,
                primary: false,
            });
            if command_options::entry(&self.windows, panel, &command.id).is_some() {
                choices.push(Choice::Options(command.id.clone()));
                let label = if self.windows.locale() == Locale::SimplifiedChinese {
                    format!("{}的选项", command.label)
                } else {
                    format!("Options for {}", command.label)
                };
                buttons.push(Button {
                    label,
                    dismiss: false,
                    primary: false,
                });
            }
        }
    }

    pub(super) fn route(&self, card: &mut Presented, index: usize, may_write: bool) -> Route {
        if let Some(menu) = card.options.as_mut() {
            return match menu.choose(&self.windows, &card.overlay, index) {
                Outcome::Waiting => Route::Keep,
                Outcome::Cancel => Route::Close,
                Outcome::Launch(launch) => Route::Capture(Choice::Launch(launch)),
            };
        }
        match card.choices.get(index) {
            Some(Choice::Options(id)) => {
                let Some(mut menu) = Menu::open(&self.windows, card.panel, id, may_write) else {
                    return Route::Close;
                };
                if menu.present(&self.windows, &card.overlay).is_err() {
                    return Route::Close;
                }
                card.options = Some(menu);
                Route::Keep
            }
            Some(choice) => Route::Capture(choice.clone()),
            None => Route::Close,
        }
    }

    pub(super) fn dispatch_command(&self, panel: DocumentToken, choice: Choice) -> Option<Phase> {
        let (event, mut values) = match choice {
            Choice::Ask => ("selection.ask", json!({})),
            Choice::Run(id) => ("shortcut.command", json!({"id":id})),
            Choice::Launch(launch) => (
                "shortcut.command",
                json!({
                    "id":launch.id, "arguments":launch.arguments, "intent":launch.intent
                }),
            ),
            Choice::Options(_) => return None,
        };
        if event == "selection.ask" {
            let _ = self.windows.show(
                ai_win_core::capabilities::surfaces::RendererSurface::Panel,
                true,
            );
        } else if let Some(target) = selection::write_target(panel) {
            values["target"] = target;
        }
        let _ = self.windows.send(panel, event, values);
        None
    }
}
