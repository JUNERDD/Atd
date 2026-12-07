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

pub(in crate::capture) enum Outcome {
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
pub(in crate::capture) struct Choice {
    overlay: Rc<Overlay>,
    phase: Phase,
    locale: Locale,
    controls: Result<Consent, Unavailable>,
    presented: Instant,
    live: Option<Arc<AtomicBool>>,
}

impl Choice {
    pub fn open(windows: &ModuleWindows, token: DocumentToken) -> Result<Self, String> {
        let choice = Self {
            overlay: windows.overlay(token, Position::Top)?,
            phase: Phase::Choose,
            locale: windows.locale(),
            controls: elements::programmatic_access(),
            presented: Instant::now(),
            live: None,
        };
        choice.show("")?;
        Ok(choice)
    }

    fn show(&self, message: &str) -> Result<(), String> {
        let t = |key| self.locale.text(key).unwrap_or_default();
        let button = |text: &str, dismiss, primary| Button {
            label: text.into(),
            dismiss,
            primary,
        };
        let mut buttons = vec![button(t("common.cancel"), true, false)];
        let (title, body) = match &self.phase {
            Phase::Choose => {
                buttons.push(button(
                    t("windows.capture.picker.systemPicker"),
                    false,
                    true,
                ));
                if self.controls.is_ok() {
                    buttons.push(button(
                        t("windows.capture.picker.selectControlEllipsis"),
                        false,
                        false,
                    ));
                }
                let hint = if !message.is_empty() {
                    message
                } else if let Err(reason) = self.controls {
                    access_notice(reason, self.locale)
                } else {
                    t("windows.capture.picker.chooseHint")
                };
                (t("windows.capture.picker.chooseTitle"), hint.to_owned())
            }
            Phase::Confirm(candidate) => {
                buttons.push(button(
                    t("windows.capture.picker.captureConfirmedWindow"),
                    false,
                    true,
                ));
                (
                    t("windows.capture.picker.selectControlTitle"),
                    format!(
                        "{}\n{}",
                        candidate.label(),
                        match candidate.consent() {
                            Consent::Allowed => t("windows.capture.picker.confirmedOnly"),
                            Consent::Ask => t("windows.capture.picker.consentAsk"),
                        }
                    ),
                )
            }
            Phase::Await(_) => (t("windows.capture.picker.checkingAccess"), String::new()),
        };
        self.overlay.present(
            Card {
                identity: "capture-source".into(),
                title: title.into(),
                body,
                buttons,
                compact: false,
                working: false,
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
                Ok(Err(error)) => outcome(error, self.locale),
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
                Err(Failure::Target(_)) => self.show(
                    self.locale
                        .text("windows.capture.picker.focusWindowRetry")
                        .unwrap_or_default(),
                )?,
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
                    Err(error) => return outcome(error, self.locale),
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

fn outcome(error: Failure, locale: Locale) -> Result<Outcome, String> {
    match error {
        Failure::Access(Unavailable::Cancelled) => Ok(Outcome::Cancel),
        Failure::Access(reason) => Err(access_notice(reason, locale).into()),
        Failure::Target(message) => Err(message),
    }
}

fn access_notice(reason: Unavailable, locale: Locale) -> &'static str {
    let key = match reason {
        Unavailable::Unsupported => "windows.capture.picker.access.unsupported",
        Unavailable::MissingDeclaration => "windows.capture.picker.access.missingDeclaration",
        Unavailable::UserDenied => "windows.capture.picker.access.userDenied",
        Unavailable::SystemDenied => "windows.capture.picker.access.systemDenied",
        Unavailable::Unverified | Unavailable::PromptNotConfirmed | Unavailable::Cancelled => {
            "windows.capture.picker.access.unverified"
        }
    };
    locale.text(key).unwrap_or_default()
}
