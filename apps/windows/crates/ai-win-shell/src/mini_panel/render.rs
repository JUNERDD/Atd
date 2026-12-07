use super::{Action, Mini, Mode, capture};
use crate::app::module_windows::overlays::{
    Button, Card, Content, Position,
    edge::{MiniIcon, MiniMode},
};

impl Mini {
    pub(super) fn render(&self) -> Result<(), String> {
        let Some(token) = self.token.get() else {
            return Ok(());
        };
        if !self.prefs.borrow().shown {
            self.overlay.take();
            self.actions.borrow_mut().clear();
            return Ok(());
        }
        if self.overlay.borrow().is_none() {
            self.overlay
                .replace(Some(self.windows.overlay(token, Position::Right)?));
        }
        let binding = self.overlay.borrow();
        let overlay = binding.as_ref().ok_or("Mini panel is unavailable.")?;
        overlay.configure_edge(self.prefs.borrow().anchor.clone());
        let locale = self.windows.locale();
        let label = |key| locale.text(key).unwrap_or_default();
        let mode = match self.mode.get() {
            Mode::Tucked => MiniMode::Tucked,
            Mode::Expanded => MiniMode::Expanded,
            Mode::Commands(_) => MiniMode::Commands,
        };
        let mut buttons = Vec::new();
        let mut actions = Vec::new();
        let mut icons = Vec::new();
        let mut add = |text: &str, action: Action| {
            icons.push(icon(mode, &action));
            buttons.push(Button {
                label: text.into(),
                dismiss: false,
                primary: false,
            });
            actions.push(action);
        };
        let (width, height) = match self.mode.get() {
            Mode::Tucked => {
                add(label("windows.miniPanel.open"), Action::Expand);
                (12, 44)
            }
            Mode::Expanded => {
                add(label("miniPanel.open"), Action::Panel);
                add(label("miniPanel.newTask"), Action::New);
                if capture::supported() {
                    add(label("capture.bar.screenshot"), Action::Screenshot);
                }
                if !self.commands.borrow().is_empty() {
                    add(label("miniPanel.commands"), Action::Commands(0));
                }
                if super::super::task_activity::available(&self.windows) {
                    add(label("taskActivity.title"), Action::Activity);
                }
                add(label("windows.miniPanel.collapse"), Action::Collapse);
                (48, buttons.len() as i32 * 32 + 20)
            }
            Mode::Commands(page) => {
                let cmds = self.commands.borrow();
                let pages = cmds.len().div_ceil(8).max(1);
                let page = page.min(pages - 1);
                for (id, name) in cmds.iter().skip(page * 8).take(8) {
                    add(name, Action::Command(id.clone()));
                }
                if page > 0 {
                    add(
                        label("windows.common.previousPage"),
                        Action::Commands(page - 1),
                    );
                }
                if page + 1 < pages {
                    add(label("windows.common.nextPage"), Action::Commands(page + 1));
                }
                add(label("commandOptions.key.back"), Action::Expand);
                (212, buttons.len() as i32 * 32 + 20)
            }
        };
        overlay.present_content(
            Card {
                identity: "mini-panel".into(),
                title: String::new(),
                body: String::new(),
                compact: false,
                working: false,
                buttons,
            },
            width,
            height,
            None,
            Content::MiniPanel { mode, icons },
        )?;
        self.actions.replace(actions);
        Ok(())
    }
}

fn icon(mode: MiniMode, action: &Action) -> MiniIcon {
    if matches!(mode, MiniMode::Commands) {
        return MiniIcon::Label;
    }
    match action {
        Action::Expand | Action::Panel => MiniIcon::Atd,
        Action::New => MiniIcon::NewTask,
        Action::Screenshot => MiniIcon::Screenshot,
        Action::Commands(_) => MiniIcon::Commands,
        Action::Activity => MiniIcon::Activity,
        Action::Collapse => MiniIcon::Collapse,
        Action::Command(_) => MiniIcon::Label,
    }
}
