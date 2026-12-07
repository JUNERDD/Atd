use super::{
    super::{
        Action,
        card::Presentation,
        options::{Options, Page, Pick},
    },
    catalog::{Entry, entry},
};
use crate::app::module_windows::{
    ModuleWindows,
    overlays::{Card, Content, Overlay},
};
use ai_win_core::{capabilities::surfaces::DocumentToken, localization::Locale};
use serde_json::{Value, json};

#[derive(Clone)]
pub(in crate::capabilities::surfaces) struct Launch {
    pub id: String,
    pub arguments: Value,
    pub intent: &'static str,
}

pub(in crate::capabilities::surfaces) enum Outcome {
    Waiting,
    Cancel,
    Launch(Launch),
}

pub(in crate::capabilities::surfaces) struct Menu {
    panel: DocumentToken,
    command: Entry,
    options: Options,
    page: Page,
    actions: Vec<Action>,
}

impl Menu {
    pub fn open(
        windows: &ModuleWindows,
        panel: DocumentToken,
        id: &str,
        may_write: bool,
    ) -> Option<Self> {
        let command = entry(windows, panel, id)?;
        let options = Options::safe_menu(&command.parameters, &command.output, may_write);
        let page = if options.parameters_empty() {
            Page::Output
        } else {
            Page::All
        };
        Some(Self {
            panel,
            command,
            options,
            page,
            actions: Vec::new(),
        })
    }

    pub fn present(&mut self, windows: &ModuleWindows, overlay: &Overlay) -> Result<(), String> {
        let mut ui = Presentation {
            card: Card {
                identity: "command-options".into(),
                title: self.command.name.clone(),
                body: String::new(),
                buttons: Vec::new(),
                compact: false,
            },
            actions: Vec::new(),
            input: None,
            height: 160,
            content: Content::Plain,
            zh: windows.locale() == Locale::SimplifiedChinese,
            groups: Vec::new(),
        };
        self.options.rows(&mut ui, self.page, false);
        if self.page == Page::All {
            ui.button(
                &ui.text("Run", "运行"),
                Action::RunOptions(false),
                true,
                false,
            );
        } else if !self.options.parameters_empty() {
            ui.button(
                &ui.text("Back", "返回"),
                Action::Browse(Page::All),
                false,
                false,
            );
        }
        ui.button(
            &ui.text("Cancel", "取消"),
            Action::event("close"),
            false,
            true,
        );
        let height = (104 + ui.card.buttons.len() as i32 * 35).clamp(150, 650);
        let content = Content::Activity(ui.groups);
        overlay.present_content(ui.card, 304, height, None, content)?;
        self.actions = ui.actions;
        Ok(())
    }

    pub fn choose(&mut self, windows: &ModuleWindows, overlay: &Overlay, index: usize) -> Outcome {
        if !entry(windows, self.panel, &self.command.id)
            .is_some_and(|current| self.command.same_definition(&current))
        {
            return Outcome::Cancel;
        }
        match self.actions.get(index) {
            Some(Action::Browse(page)) => {
                self.page = *page;
            }
            Some(Action::Pick(pick)) => {
                let pick = *pick;
                let changed = self.options.pick(pick);
                if matches!(pick, Pick::Output(_)) && self.options.parameters_empty() {
                    return self.launch(false);
                }
                if changed && matches!(pick, Pick::Choice(..) | Pick::Toggle(_)) {
                    let mut remembered = self.options.arguments();
                    if let Some(values) = remembered.as_object_mut() {
                        values.remove("output");
                    }
                    if windows
                        .send(
                            self.panel,
                            "commandOptions.picked",
                            json!({
                                "id":self.command.id, "arguments":remembered
                            }),
                        )
                        .is_err()
                    {
                        return Outcome::Cancel;
                    }
                }
                self.page = Page::All;
            }
            Some(Action::RunOptions(edit)) => return self.launch(*edit),
            _ => return Outcome::Cancel,
        }
        self.present(windows, overlay)
            .map_or(Outcome::Cancel, |()| Outcome::Waiting)
    }

    fn launch(&self, edit: bool) -> Outcome {
        Outcome::Launch(Launch {
            id: self.command.id.clone(),
            arguments: self.options.arguments(),
            intent: if edit { "edit" } else { "run" },
        })
    }
}
