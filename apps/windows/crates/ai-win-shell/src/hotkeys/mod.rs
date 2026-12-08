mod gating;
pub(crate) mod keyboard_handoff;
mod launch;
mod low_level_hook;
mod power;
pub(super) mod recording_key;
mod registrar;
mod release_wait;
mod worker;

use crate::{
    app::module_windows::{Caller, ModuleWindows},
    capabilities::shell_modules::{Context, Extension},
};
use ai_win_core::{
    bridge::generated::native::{RECORD_SHORTCUT_ID, SCREENSHOT_SHORTCUT_ID},
    capabilities::{
        arbiter::DeviceArbiter,
        surfaces::{DocumentToken, RendererSurface::Panel, SurfaceChange, SurfaceEvent},
    },
    hotkeys::Accelerator,
};
use keyboard_handoff::{foreground, on_input_desktop};
use registrar::{Registration, rejection};
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    collections::BTreeSet,
    sync::Arc,
};
use worker::{Command, Worker};
pub(super) fn input_watch() -> Option<impl Fn() -> bool + Send + Sync + 'static> {
    worker::input_watch()
}

pub(super) fn register_with_capture(
    context: &Context,
    screenshot: bool,
    recording_available: bool,
) -> Result<Option<Box<dyn Extension>>, String> {
    Ok(Some(Box::new(Hotkeys {
        windows: context.windows.clone(),
        devices: context.devices.clone(),
        worker: RefCell::new(Worker::start(context.wake.clone())),
        wake: context.wake.clone(),
        panel: Cell::new(None),
        recording: RefCell::new(None),
        screenshot,
        recording_available,
        selection_wanted: Cell::new(false),
        pending: RefCell::new(None),
    })))
}

struct Recording {
    document: DocumentToken,
    hwnd: usize,
    sessions: BTreeSet<u64>,
}

struct Hotkeys {
    windows: ModuleWindows,
    devices: DeviceArbiter,
    worker: RefCell<Option<Worker>>,
    wake: Arc<dyn Fn() + Send + Sync>,
    panel: Cell<Option<DocumentToken>>,
    recording: RefCell<Option<Recording>>,
    screenshot: bool,
    recording_available: bool,
    selection_wanted: Cell<bool>,
    pending: RefCell<Option<launch::Pending>>,
}

impl Hotkeys {
    fn start_worker_if_needed(&self) {
        let mut worker = self.worker.borrow_mut();
        if worker.is_none() {
            *worker = Worker::start(self.wake.clone());
        }
    }

    fn request(&self, command: Command) -> Result<Option<Value>, String> {
        let reply = self
            .worker
            .borrow()
            .as_ref()
            .ok_or("Global shortcuts are unavailable.")?
            .send(command);
        if reply.is_err() {
            // A request whose result cannot be matched to this document loses its registration.
            self.worker.borrow_mut().take();
        }
        reply
    }

    fn available(&self) -> bool {
        self.worker.borrow().as_ref().is_some_and(Worker::available)
    }

    fn replace(&self, caller: &Caller, input: &Value) -> Result<Value, String> {
        let document = caller.token.ok_or("Shortcut owner has closed.")?;
        let registrations = input["registrations"]
            .as_array()
            .ok_or("Missing shortcut list.")?;
        if registrations.len() > 256 {
            return Err("Too many shortcuts.".into());
        }
        let list = registrations
            .iter()
            .map(|item| {
                let id = item["id"].as_str().ok_or("Missing shortcut id.")?;
                Ok(Registration {
                    available: match id {
                        SCREENSHOT_SHORTCUT_ID => self.screenshot,
                        RECORD_SHORTCUT_ID => self.recording_available,
                        _ => true,
                    },
                    id: id.to_owned(),
                    accelerator: item["accelerator"].as_str().and_then(Accelerator::parse),
                })
            })
            .collect::<Result<Vec<_>, String>>()?;

        self.start_worker_if_needed();
        let response = self.request(Command::Replace(list.clone())).ok().flatten();
        self.panel.set(response.as_ref().map(|_| document));
        self.selection_wanted
            .set(response.is_some() && input["selectionWanted"] == true);
        Ok(response.unwrap_or_else(|| json!({
            "results": list.iter()
                .map(|item| rejection(item, if item.accelerator.is_some() { "unavailable" } else { "invalid" }))
                .collect::<Vec<_>>()
        })))
    }

    fn record(&self, caller: &Caller, input: &Value) -> Result<Value, String> {
        let session = input["session"]
            .as_u64()
            .filter(|&id| id != 0)
            .ok_or("Invalid shortcut recording session.")?;
        let document = caller.token.ok_or("Shortcut owner has closed.")?;
        let mut recording = self.recording.borrow_mut();
        if input["active"] == true {
            let hwnd = caller.owner.0 as usize;
            if hwnd == 0 || foreground() != hwnd || !on_input_desktop() {
                return Err(
                    "Focus the recording window while global shortcuts are available.".into(),
                );
            }
            self.start_worker_if_needed();
            if !self.available() {
                return Err("Global shortcuts are unavailable.".into());
            }
            if let Some(active) = recording
                .as_mut()
                .filter(|active| active.document == document)
            {
                if active.sessions.len() >= 32 && !active.sessions.contains(&session) {
                    return Err("Too many active shortcut recordings.".into());
                }
                active.sessions.insert(session);
                return Ok(json!({}));
            }
            self.request(Command::Pause(true))?;
            self.pending.borrow_mut().take();
            *recording = Some(Recording {
                document,
                hwnd,
                sessions: BTreeSet::from([session]),
            });
        } else if let Some(active) = recording
            .as_mut()
            .filter(|active| active.document == document)
        {
            active.sessions.remove(&session);
            if active.sessions.is_empty() {
                drop(recording);
                self.resume();
            }
        } else if !self.available() {
            return Err("Global shortcuts are unavailable.".into());
        }
        Ok(json!({}))
    }

    fn resume(&self) {
        if self.recording.borrow_mut().take().is_some() {
            let _ = self.request(Command::Pause(false));
            self.notice();
        }
    }

    fn notice(&self) {
        if let Some(panel) = self.windows.document(Panel) {
            let _ = self.windows.send(panel, "shortcuts.changed", json!({}));
        }
    }
}

impl Extension for Hotkeys {
    fn calls(&self) -> &[&'static str] {
        &["shortcuts.set", "shortcuts.recording"]
    }

    fn call(&self, caller: &Caller, name: &str, input: &Value) -> Result<Value, String> {
        match name {
            "shortcuts.set" => self.replace(caller, input),
            "shortcuts.recording" => self.record(caller, input),
            _ => Err("Unsupported shortcut call.".into()),
        }
    }

    fn surface_event(&self, event: &SurfaceEvent) {
        if let SurfaceChange::Invalidated(document) = event.change
            && self.panel.get() == Some(document)
        {
            self.panel.set(None);
            self.selection_wanted.set(false);
            self.pending.borrow_mut().take();
            let _ = self.request(Command::Replace(Vec::new()));
        }
        let ending = self.recording.borrow().as_ref().is_some_and(|active| {
            matches!(event.change, SurfaceChange::Invalidated(token) if token == active.document)
                || (event.surface == active.document.surface()
                    && matches!(
                        event.change,
                        SurfaceChange::Visibility(false) | SurfaceChange::Closed
                    ))
        });
        if ending {
            self.resume();
        }
    }

    fn tick(&self) {
        let lost_focus = self.recording.borrow().as_ref().is_some_and(|active| {
            self.windows.document(active.document.surface()) != Some(active.document)
                || foreground() != active.hwnd
                || !on_input_desktop()
                || !self.available()
        });
        if lost_focus {
            self.resume();
        }
        if let Some(worker) = self.worker.borrow().as_ref() {
            if worker.changed() {
                self.notice();
            }
            self.finish_selection(worker);
            if let Some(action) = worker.take_ready()
                && self.recording.borrow().is_none()
            {
                self.fire(worker, action);
            }
        }
    }

    fn shutdown(&self) {
        self.pending.borrow_mut().take();
        self.panel.set(None);
        self.recording.borrow_mut().take();
        self.worker.borrow_mut().take();
    }
}
