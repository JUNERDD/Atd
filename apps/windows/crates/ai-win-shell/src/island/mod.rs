mod card;
pub(super) mod command_options;
mod compose;
pub(super) mod lightbox;
mod options;
mod review;
mod write;

use crate::{
    app::module_windows::{
        Caller, ModuleWindows,
        overlays::{Overlay, Position},
    },
    capabilities::{
        clipboard,
        shell_modules::{Context, Extension, ServiceConnectionChange},
    },
};
use ai_win_core::capabilities::{
    arbiter::{DeviceArbiter, DeviceResource},
    surfaces::{DocumentToken, RendererSurface::Panel, SurfaceChange, SurfaceEvent},
};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    rc::Rc,
    time::{Duration, Instant},
};

pub(super) fn register(ctx: &Context) -> Result<Option<Box<dyn Extension>>, String> {
    Ok(Some(Box::new(Island {
        windows: ctx.windows.clone(),
        devices: ctx.devices.clone(),
        current: RefCell::default(),
        warm: RefCell::default(),
    })))
}

enum Action {
    Event(Value),
    Browse(options::Page),
    Back(Option<options::Page>),
    Pick(options::Pick),
    RunOptions(bool),
    Copy,
    Write(bool),
    Compose(bool),
    Attach,
    ListFiles(bool),
    RemoveFile(usize),
    Adjustment(usize),
    SubmitAdjustment,
}

struct Current {
    target: String,
    state: Value,
    token: DocumentToken,
    overlay: Rc<Overlay>,
    actions: Vec<Action>,
    write: Option<write::Pending>,
    options: options::Options,
    option_page: Option<options::Page>,
    review: review::Review,
    compose: compose::Draft,
    notice: Option<Instant>,
    awaiting: bool,
    input_revision: u64,
}

struct Island {
    windows: ModuleWindows,
    devices: DeviceArbiter,
    current: RefCell<Option<Current>>,
    warm: RefCell<Option<(DocumentToken, Rc<Overlay>)>>,
}

impl Island {
    fn draw(&self, c: &mut Current) -> Result<(), String> {
        let presentation = card::render(self, c)?;
        let width = if presentation.card.compact { 348 } else { 528 };
        c.overlay.present_content(
            presentation.card,
            width,
            presentation.height,
            presentation.input,
            presentation.content,
        )?;
        c.actions = presentation.actions;
        Ok(())
    }

    fn emit(&self, c: &Current, mut event: Value) -> Result<(), String> {
        event["target"] = json!(c.target);
        self.windows.send(c.token, "commandProgress.action", event)
    }

    fn act(&self, c: &mut Current, index: usize, text: Option<String>) -> Result<bool, String> {
        let Some(action) = c.actions.get(index) else {
            return Ok(false);
        };
        let event = match action {
            Action::Event(event) => event.clone(),
            Action::RunOptions(edit) => {
                self.emit(c, json!({"action":if *edit {"edit"} else {"run"},"arguments":c.options.arguments()}))?;
                self.draw_working(c)?;
                return Ok(false);
            }
            Action::Compose(open) => {
                let Some(input) = c
                    .compose
                    .submission(text.as_deref().unwrap_or_default(), *open)
                else {
                    return Ok(false);
                };
                json!({"action":if *open {"open"} else {"run"},"compose":input})
            }
            Action::SubmitAdjustment => {
                let Some(adjust) = c
                    .review
                    .adjustment(&c.state["review"], text.as_deref().unwrap_or_default())
                else {
                    return Ok(false);
                };
                json!({"action":"adjust","adjust":adjust})
            }
            Action::Adjustment(i) => {
                c.review.toggle(&c.state["review"], *i);
                self.draw(c)?;
                return Ok(false);
            }
            Action::Browse(page) => {
                c.option_page = Some(*page);
                self.draw(c)?;
                return Ok(false);
            }
            Action::Back(page) => {
                c.option_page = *page;
                self.draw(c)?;
                return Ok(false);
            }
            Action::Pick(pick) => {
                self.pick(c, *pick)?;
                return Ok(false);
            }
            Action::ListFiles(open) => {
                c.compose.removing = *open;
                self.draw(c)?;
                return Ok(false);
            }
            Action::RemoveFile(i) => {
                c.compose.remove(*i);
                self.draw(c)?;
                return Ok(false);
            }
            Action::Write(_) | Action::Attach => return Ok(false),
            Action::Copy => {
                let _lease = self.devices.claim(&[DeviceResource::Clipboard])?;
                clipboard::write(
                    self.windows.owner(Panel)?.hwnd,
                    c.state["answer"].as_str().ok_or("Answer is unavailable.")?,
                )?;
                json!({"action":"close"})
            }
        };
        let action = event["action"].as_str().unwrap_or_default();
        let requests_version = matches!(action, "adjust" | "regenerate");
        if requests_version && (c.awaiting || review::pending(&c.state["review"])) {
            return Ok(false);
        }
        let hold = requests_version || matches!(action, "stop" | "version");
        self.emit(c, event)?;
        if requests_version {
            c.awaiting = true;
            c.input_revision = c.input_revision.wrapping_add(1);
            self.draw(c)?;
        }
        Ok(!hold)
    }

    fn replace_state(&self, c: &mut Current, next: Value) {
        if c.state == next {
            return;
        }
        c.write.take();
        let phase = next["phase"].as_str().unwrap_or_default();
        let phase_changed = c.state["phase"] != phase;
        if phase == "choose" {
            let cursor = super::selection::write_availability(c.token, &c.target).is_some();
            c.options = options::Options::new(&next["options"], Some(&next["output"]), cursor);
        }
        if phase != "compose" || phase_changed || next["attach"] != c.state["attach"] {
            c.compose = compose::Draft::default();
        }
        if !review::same_page(&c.state["review"], &next["review"]) || phase_changed {
            c.review = review::Review::new(&next["review"]);
            c.option_page = None;
            c.input_revision = c.input_revision.wrapping_add(1);
        }
        c.notice = None;
        c.awaiting = false;
        c.state = next;
    }
}

impl Extension for Island {
    fn calls(&self) -> &[&'static str] {
        &[
            "commandProgress.show",
            "commandProgress.hide",
            "commandOptions.set",
        ]
    }

    fn call(&self, caller: &Caller, name: &str, args: &Value) -> Result<Value, String> {
        if name == "commandOptions.set" {
            return command_options::replace(&self.windows, caller, args);
        }
        let token = caller
            .token
            .filter(|t| t.surface() == Panel && self.windows.document(Panel) == Some(*t))
            .ok_or("Only the current panel owns command results.")?;
        let target = args["target"].as_str().ok_or("Missing target.")?;
        let mut state = self.current.borrow_mut();
        match name {
            "commandProgress.show" => {
                if state
                    .as_ref()
                    .is_none_or(|s| s.token != token || s.target != target)
                {
                    *state = Some(Current {
                        token,
                        overlay: match self.warm.take() {
                            Some((doc, view)) if doc == token && view.available() => view,
                            _ => self.windows.overlay(token, Position::Top)?,
                        },
                        target: target.into(),
                        state: Value::Null,
                        actions: Vec::new(),
                        write: None,
                        options: options::Options::default(),
                        option_page: None,
                        review: review::Review::default(),
                        compose: compose::Draft::default(),
                        notice: None,
                        awaiting: false,
                        input_revision: 0,
                    });
                }
                let current = state.as_mut().ok_or("The card is unavailable.")?;
                self.replace_state(current, args["state"].clone());
                if let Err(error) = self.draw(current) {
                    state.take();
                    return Err(error);
                }
            }
            "commandProgress.hide" => {
                if state
                    .as_ref()
                    .is_some_and(|c| c.token == token && c.target == target)
                {
                    state.take();
                }
            }
            _ => return Err("Unknown result action.".into()),
        }
        Ok(json!({}))
    }

    fn tick(&self) {
        self.poll_attachment();
        self.poll_write();
        let mut held = self.current.borrow_mut();
        let Some(c) = held.as_mut() else { return };
        if self.windows.document(Panel) != Some(c.token) || !c.overlay.available() {
            held.take();
            return;
        }
        if let Some((index, text)) = c.overlay.take_submission() {
            if c.write.is_some()
                && !matches!(c.actions.get(index), Some(Action::Event(event)) if event["action"] == "close")
            {
                return;
            }
            if matches!(c.actions.get(index), Some(Action::Attach)) {
                let token = c.token;
                drop(held);
                self.attach(token);
                return;
            }
            if let Some(Action::Write(replace)) = c.actions.get(index) {
                let (replace, target, token) = (*replace, c.target.clone(), c.token);
                let answer = c.state["answer"].as_str().unwrap_or_default().to_owned();
                drop(held);
                self.write_answer(token, target, replace, answer);
                return;
            }
            match self.act(c, index, text) {
                Ok(true) => {
                    held.take();
                }
                Ok(false) => {}
                Err(_) => {
                    self.replace_state(
                        c,
                        json!({"phase":"notice","message":card::action_error(self)}),
                    );
                    let _ = self.draw(c);
                }
            }
            return;
        }
        if c.state["phase"] == "notice" && c.overlay.ready() {
            let since = c.notice.get_or_insert_with(Instant::now);
            if since.elapsed() >= Duration::from_secs(5) {
                let _ = self.emit(c, json!({"action":"close"}));
                held.take();
            }
        }
    }

    fn surface_event(&self, event: &SurfaceEvent) {
        if event.surface != Panel {
            return;
        }
        match event.change {
            SurfaceChange::Ready(token) if self.current.borrow().is_none() => {
                if let Ok(view) = self.windows.overlay(token, Position::Top) {
                    self.warm.replace(Some((token, view)));
                }
            }
            SurfaceChange::Invalidated(token) => self.retire_options(Some(token)),
            SurfaceChange::Closed => self.retire_options(None),
            _ => {}
        }
    }

    fn service_connection(&self, change: ServiceConnectionChange) {
        if matches!(change, ServiceConnectionChange::Disconnected(_)) {
            self.current.take();
        }
    }

    fn shutdown(&self) {
        self.shutdown_options();
    }
}
