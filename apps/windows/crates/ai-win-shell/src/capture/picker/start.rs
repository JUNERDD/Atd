use super::elements::{self, Candidate, Source};
use crate::app::module_windows::{
    ModuleWindows,
    overlays::{Button, Card, Overlay, Position},
};
use ai_win_core::{capabilities::surfaces::DocumentToken, localization::Locale};
use std::{
    rc::Rc,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, TryRecvError},
    },
    time::{Duration, Instant},
};

pub(in crate::capabilities::surfaces::capture) enum Outcome {
    Waiting,
    Cancel,
    System,
    Controls(Source),
}
enum Phase {
    Choose,
    Confirm(Candidate),
    Await(Receiver<Result<Source, String>>),
}
pub(in crate::capabilities::surfaces::capture) struct Choice {
    overlay: Rc<Overlay>,
    phase: Phase,
    zh: bool,
    controls: bool,
    presented: Instant,
    live: Option<Arc<AtomicBool>>,
}

impl Choice {
    pub fn open(windows: &ModuleWindows, token: DocumentToken) -> Result<Self, String> {
        let choice = Self {
            overlay: windows.overlay(token, Position::Top)?,
            phase: Phase::Choose,
            zh: windows.locale() == Locale::SimplifiedChinese,
            controls: elements::programmatic_supported(),
            presented: Instant::now(),
            live: None,
        };
        choice.show("")?;
        Ok(choice)
    }

    fn show(&self, message: &str) -> Result<(), String> {
        let t = |en, zh| if self.zh { zh } else { en };
        let button = |text: &str, dismiss, primary| Button {
            label: text.into(),
            dismiss,
            primary,
        };
        let mut buttons = vec![button(t("Cancel", "取消"), true, false)];
        let (title, body) = match &self.phase {
            Phase::Choose => {
                buttons.push(button(t("System picker", "系统选源"), false, true));
                if self.controls {
                    buttons.push(button(t("Select a control…", "选择控件…"), false, false));
                }
                let hint = if !message.is_empty() {
                    message
                } else if self.controls {
                    t(
                        "Use the system picker, or focus a window to select one of its controls.",
                        "使用系统选源器，或先聚焦窗口，再选择其中的控件。",
                    )
                } else {
                    t(
                        "Choose a window or display to capture.",
                        "选择要截图的窗口或显示器。",
                    )
                };
                (
                    t("Choose a capture source", "选择截图来源"),
                    hint.to_owned(),
                )
            }
            Phase::Confirm(candidate) => {
                buttons.push(button(
                    t("Capture confirmed window", "截取已确认的窗口"),
                    false,
                    true,
                ));
                (
                    t("Select a control", "选择控件"),
                    format!(
                        "{}\n{}",
                        candidate.label(),
                        t(
                            "Select controls in the confirmed window only.",
                            "仅在已确认的窗口内选择控件。"
                        )
                    ),
                )
            }
            Phase::Await(_) => (
                t("Checking window access…", "正在检查窗口访问权限…"),
                String::new(),
            ),
        };
        self.overlay.present(
            Card {
                identity: "capture-source".into(),
                title: title.into(),
                body,
                buttons,
                compact: false,
            },
            480,
            144,
        )
    }

    pub fn poll(&mut self) -> Result<Outcome, String> {
        if !self.overlay.available()
            || (!self.overlay.ready() && self.presented.elapsed() > Duration::from_secs(6))
        {
            return Ok(Outcome::Cancel);
        }
        let action = self.overlay.take_action();
        if action == Some(0) {
            return Ok(Outcome::Cancel);
        }
        if let Phase::Await(result) = &self.phase {
            return match result.try_recv() {
                Ok(Ok(source)) => {
                    self.live.take();
                    Ok(Outcome::Controls(source))
                }
                Ok(Err(error)) => Err(error),
                Err(TryRecvError::Empty) => Ok(Outcome::Waiting),
                Err(TryRecvError::Disconnected) => Err("Window capture stopped.".into()),
            };
        }
        match (&self.phase, action) {
            (Phase::Choose, Some(1)) => return Ok(Outcome::System),
            (Phase::Choose, Some(2)) if self.controls => match Candidate::offer() {
                Ok(candidate) => {
                    self.phase = Phase::Confirm(candidate);
                    self.show("")?;
                }
                Err(_) => self.show(if self.zh {
                    "请聚焦自己要选的未受保护窗口后重试。"
                } else {
                    "Focus the unprotected window you want to select, then try again."
                })?,
            },
            (Phase::Confirm(_), Some(1)) => {
                let Phase::Confirm(candidate) = std::mem::replace(&mut self.phase, Phase::Choose)
                else {
                    return Ok(Outcome::Cancel);
                };
                let live = Arc::new(AtomicBool::new(true));
                self.live = Some(live.clone());
                self.phase = Phase::Await(candidate.start(live)?);
                self.show("")?;
            }
            _ => return Ok(Outcome::Waiting),
        }
        self.presented = Instant::now();
        Ok(Outcome::Waiting)
    }
}
impl Drop for Choice {
    fn drop(&mut self) {
        if let Some(live) = self.live.take() {
            live.store(false, Ordering::Release)
        }
    }
}
