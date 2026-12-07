use super::{
    ModuleWindows, Overlay,
    file::Failure,
    model::{Action, Issue, Paint},
};
use crate::app::module_windows::overlays::{Button, Card, Position};
use ai_win_core::{capabilities::surfaces::DocumentToken, localization::Locale};
use std::{
    rc::Rc,
    time::{Duration, Instant},
};

const WAIT_FOR_PAINT: Duration = Duration::from_secs(3);

#[derive(Default)]
pub(super) struct View {
    displayed: Option<(Rc<Overlay>, Instant)>,
    seen_ready: bool,
    native: bool,
}

pub(super) enum Input {
    Waiting,
    Native,
    Action(Action),
}

impl View {
    pub(super) fn show(&mut self, windows: &ModuleWindows, token: DocumentToken, issue: Issue) {
        self.clear();
        if self.native {
            return;
        }
        let copy = Copy::new(windows.locale(), issue);
        let buttons = copy
            .buttons
            .iter()
            .map(|(action, label)| Button {
                label: (*label).into(),
                dismiss: matches!(action, Action::Discard | Action::Cancel),
                primary: *action == Action::Save,
            })
            .collect();
        if let Ok(overlay) = windows.overlay(token, Position::Center)
            && overlay
                .present(
                    Card {
                        identity: "capture-recovery".into(),
                        title: copy.title.into(),
                        body: copy.body.into(),
                        buttons,
                        compact: false,
                    },
                    480,
                    156,
                )
                .is_ok()
        {
            self.displayed = Some((overlay, Instant::now() + WAIT_FOR_PAINT));
        } else {
            self.native = true;
        }
    }

    pub(super) fn cancel_copy(&self, copy: std::sync::Weak<std::sync::atomic::AtomicBool>) {
        if let Some((overlay, _)) = self.displayed.as_ref() {
            overlay.cancel_on_action([0, 0], move || {
                if let Some(live) = copy.upgrade() {
                    live.store(false, std::sync::atomic::Ordering::Release);
                }
            });
        }
    }

    pub(super) fn input(&mut self, issue: Issue) -> Input {
        let Some((overlay, deadline)) = self.displayed.as_ref() else {
            return Input::Native;
        };
        match Paint::state(
            overlay.available(),
            overlay.ready(),
            self.seen_ready,
            *deadline,
            Instant::now(),
        ) {
            Paint::Waiting => Input::Waiting,
            Paint::Ready => {
                self.seen_ready = true;
                overlay
                    .take_action()
                    .and_then(|index| Action::for_issue(issue).get(index))
                    .map_or(Input::Waiting, |action| Input::Action(*action))
            }
            Paint::Fallback => {
                self.clear();
                self.native = true;
                Input::Native
            }
        }
    }

    pub(super) fn clear(&mut self) {
        self.seen_ready = false;
        if let Some((overlay, _)) = self.displayed.take() {
            // Hide and then drop this exact generation before showing any native choice.
            // A late ready/paint callback can no longer display or act on the old object.
            overlay.hide();
        }
    }
}

struct Language(bool);

impl Language {
    fn new(locale: Locale) -> Self {
        Self(locale == Locale::SimplifiedChinese)
    }
    fn text<'a>(&self, english: &'a str, chinese: &'a str) -> &'a str {
        if self.0 { chinese } else { english }
    }
}

pub(super) struct Copy {
    pub(super) title: &'static str,
    pub(super) body: &'static str,
    pub(super) buttons: Vec<(Action, &'static str)>,
}

impl Copy {
    pub(super) fn new(locale: Locale, issue: Issue) -> Self {
        let language = Language::new(locale);
        let t = |en, zh| language.text(en, zh);
        let body = match issue {
            Issue::TooLarge => t(
                "This capture exceeds the 64 MiB attachment limit. Save a local copy or discard it.",
                "此文件超过 64 MiB 附件上限。可另存到本机或丢弃。",
            ),
            Issue::Import => t(
                "The capture could not be attached. Save a local copy or retry.",
                "未能附加此文件。可另存到本机或重试。",
            ),
            Issue::Copy => t(
                "The clipboard changed or is busy. Save a local copy or discard it.",
                "剪贴板已更改或正忙。可另存到本机或丢弃。",
            ),
            Issue::Preview => t(
                "The capture was imported. A local preview could not open. Save a local copy or retry the preview.",
                "文件已导入，但无法打开本机预览。可另存副本或重试预览。",
            ),
            Issue::Cancelled(_) => t(
                "The local copy was canceled. Save a local copy or discard the capture.",
                "已取消保存。可另存到本机或丢弃。",
            ),
            Issue::Saving => t("Saving the local copy…", "正在保存本机副本…"),
            Issue::Save(failure, _) => save_error(locale, failure),
        };
        let buttons = Action::for_issue(issue)
            .iter()
            .map(|&action| {
                let label = match action {
                    Action::Cancel => t("Cancel", "取消"),
                    Action::Discard => t("Discard", "丢弃"),
                    Action::Save => t("Save as…", "另存为…"),
                    Action::Retry => t("Retry", "重试"),
                };
                (action, label)
            })
            .collect();
        Self {
            title: t("Save capture", "保存截图或录屏"),
            body,
            buttons,
        }
    }
}

pub(super) fn save_error(locale: Locale, failure: Failure) -> &'static str {
    let language = Language::new(locale);
    match failure {
        Failure::Busy => language.text(
            "A previous copy is still stopping. Try again in a moment.",
            "上一次复制仍在停止。请稍后重试。",
        ),
        Failure::Cancelled => language.text("The local copy was canceled.", "已取消保存。"),
        Failure::Conflict => language.text(
            "A file with that name already exists. Choose a different name.",
            "同名文件已存在。请选择其他文件名。",
        ),
        Failure::Destination => language.text(
            "Choose an accessible folder on a fixed local drive.",
            "请选择本机固定磁盘上可访问的文件夹。",
        ),
        Failure::Extension => language.text(
            "Keep the .png or .mp4 extension for this capture.",
            "请保留此截图或录屏的 .png 或 .mp4 扩展名。",
        ),
        Failure::Io => language.text(
            "The local copy could not be saved. Choose another location.",
            "未能保存本机副本。请选择其他位置。",
        ),
    }
}
