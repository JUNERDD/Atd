use super::{
    State,
    monitor::{Gesture, Monitor},
    target::{Identity, Target, desktop_ready, foreground},
    toolbar_settings::Settings,
    worker::{Action, Answer, Gate, Pending},
};
use crate::app::module_windows::{
    Caller, ModuleWindows,
    overlays::{Button, Card, Overlay, Position},
};
use ai_win_core::{
    capabilities::{
        arbiter::{DeviceResource, Lease},
        surfaces::{DocumentToken, RendererSurface::Panel},
    },
    localization::Locale,
};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    rc::Rc,
    sync::Arc,
    time::{Duration, Instant},
};

const CARD_TIME: Duration = Duration::from_secs(7);

pub(super) struct Toolbar {
    monitor: Option<Monitor>,
    windows: ModuleWindows,
    ready_view: RefCell<Option<(DocumentToken, Rc<Overlay>)>>,
    settings: RefCell<Option<Settings>>,
    phase: RefCell<Option<Phase>>,
}

#[derive(Clone)]
enum Choice {
    Ask,
    Run(String),
}

struct Check {
    panel: DocumentToken,
    target: Identity,
    gesture: Gesture,
    pending: Pending,
    _lease: Lease,
}

struct Presented {
    panel: DocumentToken,
    target: Identity,
    proof: u64,
    choices: Vec<Choice>,
    overlay: Rc<Overlay>,
    expires: Instant,
}

enum Phase {
    Checking(Check),
    Presented(Presented),
    Capturing {
        panel: DocumentToken,
        choice: Choice,
        pending: Pending,
        _lease: Lease,
    },
}

impl Toolbar {
    pub(super) fn new(windows: ModuleWindows, wake: Arc<dyn Fn() + Send + Sync>) -> Self {
        Self {
            monitor: Monitor::open(wake),
            windows,
            ready_view: RefCell::new(None),
            settings: RefCell::new(None),
            phase: RefCell::new(None),
        }
    }

    pub(super) fn ready(&self) -> bool {
        self.monitor.as_ref().is_some_and(Monitor::ready)
            && self
                .ready_view
                .borrow()
                .as_ref()
                .is_some_and(|(_, overlay)| overlay.initialized())
    }

    pub(super) fn dismiss(&self, invalidate: bool) {
        let previous = self.phase.borrow_mut().take();
        if let Some(Phase::Presented(card)) = previous {
            card.overlay.hide();
        }
        if invalidate {
            self.settings.borrow_mut().take();
            self.ready_view.borrow_mut().take();
            if let Some(monitor) = &self.monitor {
                monitor.set(0);
            }
        }
    }

    pub(super) fn replace(&self, caller: &Caller, input: &Value) -> Result<Value, String> {
        let settings = Settings::parse(caller, input)?;
        self.dismiss(false);
        self.settings.replace(Some(settings));
        Ok(json!({}))
    }

    pub(super) fn tick(&self, provider: &State) {
        let Some(monitor) = self.monitor.as_ref().filter(|monitor| monitor.ready()) else {
            return;
        };
        let Some(panel) = self.windows.document(Panel) else {
            self.dismiss(true);
            return;
        };
        let current = self
            .ready_view
            .borrow()
            .as_ref()
            .is_some_and(|(document, _)| *document == panel);
        if !current && let Ok(overlay) = self.windows.overlay(panel, Position::Pointer(0, 0)) {
            self.ready_view.replace(Some((panel, overlay)));
        }
        let settings = self.settings.borrow().clone();
        let config = settings
            .as_ref()
            .filter(|settings| settings.panel == panel && self.ready() && desktop_ready());
        monitor.set(config.map_or(0, |settings| settings.gesture));
        let Some(config) = config.filter(|settings| settings.gesture != 0) else {
            self.dismiss(false);
            return;
        };
        if let Some(gesture) = monitor.take() {
            self.dismiss(false);
            if let Some(check) = self.probe(provider, config, monitor, gesture) {
                self.phase.replace(Some(Phase::Checking(check)));
            }
        }
        let phase = self.phase.borrow_mut().take();
        let next = match phase {
            Some(Phase::Checking(check)) => self.finish_probe(config, check),
            Some(Phase::Presented(card)) => self.handle_card(provider, card),
            Some(Phase::Capturing {
                panel,
                choice,
                pending,
                _lease,
            }) => match pending.poll() {
                Some(Ok(answer @ (Answer::Summoned { capture: Ok(_), .. } | Answer::Cells(_)))) => {
                    provider.store(panel, Ok(answer));
                    let (event, payload) = match choice {
                        Choice::Ask => ("selection.ask", json!({})),
                        Choice::Run(id) => {
                            let mut values = json!({"id":id});
                            if let Some(target) = super::write_target(panel) {
                                values["target"] = target;
                            }
                            ("shortcut.command", values)
                        }
                    };
                    if event == "selection.ask" {
                        let _ = self.windows.show(Panel, true);
                    }
                    let _ = self.windows.send(panel, event, payload);
                    None
                }
                Some(_) => None,
                None => Some(Phase::Capturing {
                    panel,
                    choice,
                    pending,
                    _lease,
                }),
            },
            None => None,
        };
        self.phase.replace(next);
    }

    fn probe(
        &self,
        provider: &State,
        settings: &Settings,
        monitor: &Monitor,
        gesture: Gesture,
    ) -> Option<Check> {
        let target = Target::capture(gesture.hwnd).ok()?;
        if !settings.excluded.is_empty() {
            let name = target.identity.app_name()?;
            let exe = format!("{name}.exe");
            if settings.excluded.iter().any(|id| {
                id.strip_prefix("exe:")
                    .unwrap_or(id)
                    .eq_ignore_ascii_case(&exe)
            }) {
                return None;
            }
        }
        let lease = provider
            .devices
            .claim(&[DeviceResource::ForegroundInput])
            .ok()?;
        let pending = provider
            .worker
            .submit(
                target,
                Action::ProbeToolbar(gesture),
                Arc::new(monitor.watch(gesture)),
            )
            .ok()?;
        Some(Check {
            panel: settings.panel,
            target: target.identity,
            gesture,
            pending,
            _lease: lease,
        })
    }

    fn finish_probe(&self, config: &Settings, check: Check) -> Option<Phase> {
        let (proof, cell_deadline) = match check.pending.poll() {
            None => return Some(Phase::Checking(check)),
            Some(Ok(Answer::Toolbar {
                proof,
                cell_deadline,
            })) if check.target.is_foreground() => (proof, cell_deadline),
            _ => return None,
        };
        let label = if self.windows.locale() == Locale::SimplifiedChinese {
            "问 Atd"
        } else {
            "Ask Atd"
        };
        let mut choices = Vec::new();
        let mut buttons = Vec::new();
        if cell_deadline.is_none() {
            choices.push(Choice::Ask);
            buttons.push(Button {
                label: label.into(),
                dismiss: false,
                primary: true,
            });
        }
        for command in &config.commands {
            choices.push(Choice::Run(command.id.clone()));
            buttons.push(Button {
                label: command.label.clone(),
                dismiss: false,
                primary: false,
            });
        }
        if choices.is_empty() {
            return None;
        }
        let close = if self.windows.locale() == Locale::SimplifiedChinese {
            "关闭"
        } else {
            "Close"
        };
        buttons.push(Button {
            label: close.into(),
            dismiss: true,
            primary: false,
        });
        let overlay = self
            .windows
            .overlay(
                check.panel,
                Position::Pointer(check.gesture.to.0, check.gesture.to.1),
            )
            .ok()?;
        let width = (buttons.len() * 96).clamp(184, 560) as i32;
        overlay
            .present(
                Card {
                    identity: proof.to_string(),
                    title: String::new(),
                    body: String::new(),
                    compact: true,
                    buttons,
                },
                width,
                56,
            )
            .ok()?;
        Some(Phase::Presented(Presented {
            panel: check.panel,
            target: check.target,
            proof,
            choices,
            overlay,
            expires: cell_deadline.unwrap_or_else(|| Instant::now() + CARD_TIME),
        }))
    }

    fn handle_card(&self, provider: &State, card: Presented) -> Option<Phase> {
        if card.expires <= Instant::now() || !card.target.is_foreground() {
            card.overlay.hide();
            return None;
        }
        let Some(clicked) = card.overlay.take_action() else {
            return Some(Phase::Presented(card));
        };
        card.overlay.hide();
        let choice = card.choices.get(clicked)?.clone();
        let target = Target::capture(foreground())
            .ok()
            .filter(|target| target.identity == card.target)?;
        let lease = provider
            .devices
            .claim(&[DeviceResource::ForegroundInput])
            .ok()?;
        let watch = crate::capabilities::surfaces::hotkeys::input_watch()?;
        let active: Gate = Arc::new(watch);
        let pending = provider
            .worker
            .submit(target, Action::CaptureToolbar(card.proof), active)
            .ok()?;
        Some(Phase::Capturing {
            panel: card.panel,
            choice,
            pending,
            _lease: lease,
        })
    }
}
