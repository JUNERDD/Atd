use super::presentation::Command;
use crate::app::module_windows::{
    ModuleWindows,
    overlays::{Button, Card, Overlay, Position},
};
use ai_win_core::{capabilities::surfaces::DocumentToken, localization::Locale};
use std::{
    rc::Rc,
    time::{Duration, Instant},
};

const PAGE_SIZE: usize = 12;

pub(in crate::capabilities::surfaces::capture) struct CommandPicker {
    overlay: Rc<Overlay>,
    commands: Vec<Command>,
    actions: Vec<Action>,
    page: usize,
    zh: bool,
    created: Instant,
}

enum Action {
    Close,
    Page(usize),
    Run(String),
}

pub(super) enum Pick {
    Waiting,
    Closed,
    Selected(String),
}

impl CommandPicker {
    pub(super) fn open(
        windows: &ModuleWindows,
        document: DocumentToken,
        commands: &[Command],
    ) -> Result<Self, String> {
        let mut picker = Self {
            overlay: windows.overlay(document, Position::Center)?,
            commands: commands.to_vec(),
            actions: Vec::new(),
            page: 0,
            zh: windows.locale() == Locale::SimplifiedChinese,
            created: Instant::now(),
        };
        picker.render()?;
        Ok(picker)
    }

    fn render(&mut self) -> Result<(), String> {
        let label = |en, zh| if self.zh { zh } else { en };
        let mut buttons = Vec::new();
        let mut actions = Vec::new();
        let mut button = |name: &str, action, primary| {
            buttons.push(Button {
                label: name.to_owned(),
                dismiss: matches!(action, Action::Close),
                primary,
            });
            actions.push(action);
        };
        for command in self
            .commands
            .iter()
            .skip(self.page * PAGE_SIZE)
            .take(PAGE_SIZE)
        {
            button(&command.name, Action::Run(command.id.clone()), true);
        }
        if self.page > 0 {
            button(
                label("Previous", "上一页"),
                Action::Page(self.page - 1),
                false,
            );
        }
        if (self.page + 1) * PAGE_SIZE < self.commands.len() {
            button(label("Next", "下一页"), Action::Page(self.page + 1), false);
        }
        button(label("Cancel", "取消"), Action::Close, false);
        let height = (150 + buttons.len().div_ceil(3) as i32 * 45).clamp(220, 420);
        self.overlay.present(
            Card {
                identity: "capture-command-picker".into(),
                title: label("Run a screenshot command", "选择截图指令").into(),
                body: label(
                    "The command receives the edited screenshot, including its redactions.",
                    "指令将收到编辑和遮挡后的截图。",
                )
                .into(),
                buttons,
                compact: false,
            },
            500,
            height,
        )?;
        self.actions = actions;
        Ok(())
    }

    pub(super) fn poll(&mut self, commands: &[Command]) -> Pick {
        if !self.overlay.available()
            || self.created.elapsed() > Duration::from_secs(120)
            || (!self.overlay.initialized() && self.created.elapsed() > Duration::from_secs(5))
        {
            return Pick::Closed;
        }
        match self
            .overlay
            .take_action()
            .and_then(|index| self.actions.get(index))
        {
            None => Pick::Waiting,
            Some(Action::Close) => Pick::Closed,
            Some(Action::Page(page)) => {
                self.page = *page;
                self.render().map_or(Pick::Closed, |()| Pick::Waiting)
            }
            Some(Action::Run(id)) if commands.iter().any(|command| &command.id == id) => {
                Pick::Selected(id.clone())
            }
            Some(Action::Run(_)) => Pick::Closed,
        }
    }
}

impl Drop for CommandPicker {
    fn drop(&mut self) {
        self.overlay.hide();
    }
}
