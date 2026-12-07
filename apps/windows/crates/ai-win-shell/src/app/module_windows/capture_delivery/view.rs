use super::{
    Binding, Delivery, Media, ModuleWindows, Next, Overlay, Phase, ResultAttachment,
    file::Failure,
    model::{Action, Issue, Paint},
};
use crate::app::{
    app_loop::App,
    module_windows::overlays::{Button, Card, Position},
};
use ai_win_core::{capabilities::surfaces::DocumentToken, localization::Locale};
use serde_json::Value;
use std::{
    path::PathBuf,
    rc::Rc,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::SyncSender,
    },
    time::{Duration, Instant},
};
use tempfile::TempPath;

pub(in crate::app) struct ImportCapture {
    pub(super) file: Arc<TempPath>,
    pub(super) binding: Arc<Binding>,
    pub(super) live: Arc<AtomicBool>,
    pub(super) result: SyncSender<Result<Value, Issue>>,
}

impl ImportCapture {
    pub(in crate::app) fn run(
        self,
        importer: impl FnOnce(&ai_win_relay::Endpoint, &[PathBuf]) -> Result<Value, String>,
    ) {
        let current = || {
            self.live.load(Ordering::Acquire)
                && self.binding.active()
                && ModuleWindows::capture_desktop_active()
        };
        if current() {
            let value = importer(&self.binding.endpoint, &[self.file.to_path_buf()])
                .map_err(|_| Issue::Import);
            if current() {
                let _ = self.result.send(value);
            }
        }
    }
}

pub(super) struct PreviewSource {
    batch: Value,
    file: Value,
    frames: Arc<Vec<TempPath>>,
}

impl PreviewSource {
    pub(super) fn new(batch: Value, file: Value, frames: Vec<TempPath>) -> Self {
        Self {
            batch,
            file,
            frames: Arc::new(frames),
        }
    }
}

impl Delivery {
    pub(super) fn present_imported(&mut self, app: &App, windows: &ModuleWindows) -> Next {
        if !self.authorized(app) {
            return Next::expired();
        }
        let Some(source) = &self.preview else {
            return self.prompt(windows, Issue::Preview);
        };
        let card = Media::link(&self.file, self.kind).and_then(|media| {
            let attachment = ResultAttachment::new(self.binding.clone(), source.batch.clone())?;
            if !self.authorized(app) {
                return Err("Capture delivery expired.".into());
            }
            media.show_imported(
                windows,
                self.binding.token,
                &self.binding.endpoint,
                source.file.clone(),
                attachment,
                source.frames.clone(),
            )
        });
        match card {
            Ok(first) => Next::Continue(Phase::Presenting(first, source.file.clone())),
            Err(_) => self.prompt(windows, Issue::Preview),
        }
    }
}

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
                        working: false,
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

pub(super) struct Copy {
    pub(super) title: &'static str,
    pub(super) body: &'static str,
    pub(super) buttons: Vec<(Action, &'static str)>,
}

impl Copy {
    pub(super) fn new(locale: Locale, issue: Issue) -> Self {
        let t = |key| locale.text(key).unwrap_or_default();
        let body = match issue {
            Issue::TooLarge => t("windows.captureDelivery.issue.tooLarge"),
            Issue::Import => t("windows.captureDelivery.issue.import"),
            Issue::Copy => t("windows.captureDelivery.issue.copy"),
            Issue::Preview => t("windows.captureDelivery.issue.preview"),
            Issue::Cancelled(_) => t("windows.captureDelivery.issue.cancelled"),
            Issue::Saving => t("windows.captureDelivery.issue.saving"),
            Issue::Save(failure, _) => save_error(locale, failure),
        };
        let buttons = Action::for_issue(issue)
            .iter()
            .map(|&action| {
                let key = match action {
                    Action::Cancel => "common.cancel",
                    Action::Discard => "windows.common.discard",
                    Action::Save => "windows.common.saveAs",
                    Action::Retry => "windows.common.retry",
                };
                (action, t(key))
            })
            .collect();
        Self {
            title: t("windows.captureDelivery.title"),
            body,
            buttons,
        }
    }
}

pub(super) fn save_error(locale: Locale, failure: Failure) -> &'static str {
    let key = match failure {
        Failure::Busy => "windows.captureDelivery.saveError.busy",
        Failure::Cancelled => "windows.captureDelivery.saveError.cancelled",
        Failure::Conflict => "windows.captureDelivery.saveError.conflict",
        Failure::Destination => "windows.captureDelivery.saveError.destination",
        Failure::Extension => "windows.captureDelivery.saveError.extension",
        Failure::Io => "windows.captureDelivery.saveError.io",
    };
    locale.text(key).unwrap_or_default()
}
