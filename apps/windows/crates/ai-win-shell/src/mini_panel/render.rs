use super::{Action, Mini, Mode, capture};
use crate::app::module_windows::overlays::{
    Button, Card, Content, Position,
    edge::{MiniIcon, MiniMode},
};
use ai_win_core::localization::Locale;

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
        let zh = self.windows.locale() == Locale::SimplifiedChinese;
        let label = |en, cn| if zh { cn } else { en };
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
                add(label("Open mini panel", "打开迷你面板"), Action::Expand);
                (12, 44)
            }
            Mode::Expanded => {
                add(label("Open Atd", "打开 Atd"), Action::Panel);
                add(label("New task", "新建任务"), Action::New);
                if capture::supported() {
                    add(label("Screenshot", "截图"), Action::Screenshot);
                }
                if !self.commands.borrow().is_empty() {
                    add(label("Commands", "指令"), Action::Commands(0));
                }
                if super::super::task_activity::available(&self.windows) {
                    add(label("Task activity", "任务活动"), Action::Activity);
                }
                add(label("Collapse", "收起"), Action::Collapse);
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
                    add(label("Previous", "上一页"), Action::Commands(page - 1));
                }
                if page + 1 < pages {
                    add(label("Next", "下一页"), Action::Commands(page + 1));
                }
                add(label("Back", "返回"), Action::Expand);
                (212, buttons.len() as i32 * 32 + 20)
            }
        };
        overlay.present_content(
            Card {
                identity: "mini-panel".into(),
                title: String::new(),
                body: String::new(),
                compact: false,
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
