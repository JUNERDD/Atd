use super::elements::{self, Candidate, Consent, Failure, Reply, Source, Unavailable};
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
        mpsc::TryRecvError,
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
    Await(Reply),
}
pub(in crate::capabilities::surfaces::capture) struct Choice {
    overlay: Rc<Overlay>,
    phase: Phase,
    zh: bool,
    controls: Result<Consent, Unavailable>,
    presented: Instant,
    live: Option<Arc<AtomicBool>>,
}

impl Choice {
    pub fn open(windows: &ModuleWindows, token: DocumentToken) -> Result<Self, String> {
        let choice = Self {
            overlay: windows.overlay(token, Position::Top)?,
            phase: Phase::Choose,
            zh: windows.locale() == Locale::SimplifiedChinese,
            controls: elements::programmatic_access(),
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
                if self.controls.is_ok() {
                    buttons.push(button(t("Select a control…", "选择控件…"), false, false));
                }
                let hint = if !message.is_empty() {
                    message
                } else if let Err(reason) = self.controls {
                    access_notice(reason, self.zh)
                } else {
                    t(
                        "Use the system picker, or focus a window to select one of its controls.",
                        "使用系统选源器，或先聚焦窗口，再选择其中的控件。",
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
                        match candidate.consent() {
                            Consent::Allowed => t(
                                "Select controls in the confirmed window only.",
                                "仅在已确认的窗口内选择控件。",
                            ),
                            Consent::Ask => t(
                                "After you confirm this window, Windows will ask for programmatic capture permission.",
                                "确认此窗口后，Windows 会询问是否允许程序化截图。",
                            ),
                        }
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
                Ok(Err(error)) => outcome(error, self.zh),
                Err(TryRecvError::Empty) => Ok(Outcome::Waiting),
                Err(TryRecvError::Disconnected) => Err("Window capture stopped.".into()),
            };
        }
        match (&self.phase, action) {
            (Phase::Choose, Some(1)) => return Ok(Outcome::System),
            (Phase::Choose, Some(2)) if self.controls.is_ok() => match Candidate::offer() {
                Ok(candidate) => {
                    self.phase = Phase::Confirm(candidate);
                    self.show("")?;
                }
                Err(Failure::Access(reason)) => {
                    self.controls = Err(reason);
                    self.show("")?;
                }
                Err(Failure::Target(_)) => self.show(if self.zh {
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
                match candidate.start(live) {
                    Ok(reply) => self.phase = Phase::Await(reply),
                    Err(error) => return outcome(error, self.zh),
                }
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

fn outcome(error: Failure, zh: bool) -> Result<Outcome, String> {
    match error {
        Failure::Access(Unavailable::Cancelled) => Ok(Outcome::Cancel),
        Failure::Access(reason) => Err(access_notice(reason, zh).into()),
        Failure::Target(message) => Err(message),
    }
}

fn access_notice(reason: Unavailable, zh: bool) -> &'static str {
    let (en, cn) = match reason {
        Unavailable::Unsupported => (
            "This Windows version does not support capturing controls. Use the system picker.",
            "此 Windows 版本不支持按控件截图。请使用系统选源。",
        ),
        Unavailable::MissingDeclaration => (
            "This installation does not declare programmatic capture. Use the system picker.",
            "此安装未声明程序化截图权限。请使用系统选源。",
        ),
        Unavailable::UserDenied => (
            "You declined programmatic capture. Use the system picker.",
            "你已拒绝程序化截图权限。请使用系统选源。",
        ),
        Unavailable::SystemDenied => (
            "Windows has blocked programmatic capture. Use the system picker.",
            "Windows 已阻止程序化截图。请使用系统选源。",
        ),
        Unavailable::Unverified | Unavailable::PromptNotConfirmed | Unavailable::Cancelled => (
            "Programmatic capture permission could not be verified. Use the system picker.",
            "无法确认程序化截图权限。请使用系统选源。",
        ),
    };
    if zh { cn } else { en }
}
