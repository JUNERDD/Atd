mod hover;
mod preferences;
mod render;
pub(crate) mod snap;
use super::capture;
use crate::{
    app::module_windows::{Caller, ModuleWindows, overlays::Overlay},
    capabilities::shell_modules::{Context, Extension},
};
use ai_win_core::capabilities::surfaces::{
    DocumentToken,
    RendererSurface::{Onboarding, Panel, Settings},
    SurfaceChange, SurfaceEvent,
};
use hover::{Decision, Hover, Mode};
use preferences::{OpenOn, Preferences};
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    rc::{Rc, Weak},
    time::Instant,
};

thread_local! {static LIVE:RefCell<Weak<Mini>>=RefCell::default();}
pub(super) fn register(ctx: &Context) -> Result<Option<Box<dyn Extension>>, String> {
    let state = Rc::new(Mini {
        windows: ctx.windows.clone(),
        prefs: RefCell::default(),
        token: Cell::new(None),
        overlay: RefCell::default(),
        mode: Cell::new(Mode::Tucked),
        hover: RefCell::default(),
        commands: RefCell::default(),
        actions: RefCell::default(),
        initialized: Cell::new(false),
    });
    LIVE.with_borrow_mut(|w| *w = Rc::downgrade(&state));
    Ok(Some(Box::new(Provider(state))))
}
#[derive(Clone)]
enum Action {
    Expand,
    Panel,
    New,
    Screenshot,
    Commands(usize),
    Command(String),
    Collapse,
    Activity,
}

struct Mini {
    windows: ModuleWindows,
    prefs: RefCell<Preferences>,
    token: Cell<Option<DocumentToken>>,
    overlay: RefCell<Option<Rc<Overlay>>>,
    mode: Cell<Mode>,
    hover: RefCell<Hover>,
    commands: RefCell<Vec<(String, String)>>,
    actions: RefCell<Vec<Action>>,
    initialized: Cell<bool>,
}
struct Provider(Rc<Mini>);

impl Mini {
    fn choose(&self, action: Action) -> Result<(), String> {
        let token = self.token.get().ok_or("Panel is starting.")?;
        let mode = match action {
            Action::Expand => Mode::Expanded,
            Action::Commands(page) => Mode::Commands(page),
            Action::Collapse => Mode::Tucked,
            Action::Panel => {
                self.windows.show(Panel, true)?;
                Mode::Tucked
            }
            Action::New => {
                self.windows.show(Panel, true)?;
                self.windows.send(token, "task.new", json!({}))?;
                Mode::Tucked
            }
            Action::Screenshot => {
                self.windows
                    .send(token, "shortcut.screenshot", json!({"mode":"screenshot"}))?;
                Mode::Tucked
            }
            Action::Command(id) => {
                self.windows
                    .send(token, "shortcut.command", json!({"id":id}))?;
                Mode::Tucked
            }
            Action::Activity => {
                super::task_activity::open(&self.windows, token)?;
                Mode::Tucked
            }
        };
        self.mode.set(mode);
        self.hover.borrow_mut().on_transition(mode);
        self.render()
    }
    fn publish(&self) {
        let prefs = self.prefs.borrow();
        for role in [Panel, Settings, Onboarding] {
            let _ = self.windows.publish_state(
                role,
                "miniPanel.state",
                json!({"shown":prefs.shown,"openOn":prefs.open_on}),
            );
        }
    }
    fn update(&self, prefs: Preferences) -> Result<(), String> {
        let old = self.prefs.replace(prefs.clone());
        let update = self
            .render()
            .and_then(|()| prefs.save(&self.windows.mini_panel_preferences()?));
        if update.is_err() {
            self.prefs.replace(old);
            let _ = self.render();
        } else if !prefs.shown {
            self.mode.set(Mode::Tucked);
            self.hover.borrow_mut().reset();
        } else {
            self.hover.borrow_mut().held();
        }
        self.publish();
        update
    }
}

pub(super) fn tray_shown() -> Option<bool> {
    LIVE.with_borrow(|owner| {
        owner
            .upgrade()
            .filter(|m| m.token.get().is_some())
            .map(|m| m.prefs.borrow().shown)
    })
}
pub(crate) fn tray_toggle() -> Result<(), String> {
    LIVE.with_borrow(|owner| {
        let m = owner.upgrade().ok_or("Mini panel is unavailable.")?;
        let old = m.prefs.borrow().clone();
        m.update(Preferences {
            shown: !old.shown,
            ..old
        })
    })
}

impl Extension for Provider {
    fn calls(&self) -> &[&'static str] {
        &[
            "miniPanel.setShown",
            "miniPanel.setOpenOn",
            "miniPanel.setCommands",
        ]
    }
    fn call(&self, caller: &Caller, name: &str, args: &Value) -> Result<Value, String> {
        let m = &self.0;
        let mut prefs = m.prefs.borrow().clone();
        match name {
            "miniPanel.setShown" => {
                prefs.shown = args["shown"].as_bool().ok_or("Missing visibility.")?;
                m.update(prefs.clone())?;
                Ok(json!({"shown":prefs.shown}))
            }
            "miniPanel.setOpenOn" => {
                prefs.open_on =
                    serde_json::from_value(args["openOn"].clone()).map_err(|e| e.to_string())?;
                m.update(prefs.clone())?;
                Ok(json!({"openOn":prefs.open_on}))
            }
            "miniPanel.setCommands" if caller.token == m.token.get() && caller.token.is_some() => {
                let list = args["commands"].as_array().ok_or("Missing commands.")?;
                let mut commands = Vec::new();
                for cmd in list {
                    commands.push((
                        cmd["id"].as_str().ok_or("Missing id.")?.into(),
                        cmd["name"].as_str().ok_or("Missing name.")?.into(),
                    ));
                }
                m.commands.replace(commands);
                m.render()?;
                Ok(json!({}))
            }
            _ => Err("Unsupported mini panel action.".into()),
        }
    }
    fn surface_event(&self, event: &SurfaceEvent) {
        if event.surface != Panel {
            return;
        }
        let m = &self.0;
        match event.change {
            SurfaceChange::Ready(token) => {
                m.token.set(Some(token));
                m.mode.set(Mode::Tucked);
                m.hover.borrow_mut().reset();
                if !m.initialized.replace(true)
                    && let Ok(path) = m.windows.mini_panel_preferences()
                {
                    m.prefs.replace(Preferences::load(&path));
                }
                let _ = m.render();
                m.publish();
            }
            SurfaceChange::Invalidated(t) if m.token.get() != Some(t) => {}
            SurfaceChange::Closed | SurfaceChange::Invalidated(_) => {
                m.token.take();
                m.overlay.take();
                m.hover.borrow_mut().reset();
                m.commands.borrow_mut().clear();
            }
            SurfaceChange::AppearanceChanged | SurfaceChange::DisplayChanged => {
                let _ = m.render();
            }
            _ => {}
        }
    }
    fn tick(&self) {
        let m = &self.0;
        let placement = m
            .overlay
            .borrow()
            .as_ref()
            .and_then(|overlay| overlay.take_edge_anchor());
        if let Some(anchor) = placement {
            let prefs = m.prefs.borrow().clone();
            let _ = m.update(Preferences {
                anchor: Some(anchor),
                ..prefs
            });
            return;
        }
        let selection = {
            let binding = m.overlay.borrow();
            let Some(o) = binding.as_ref() else {
                return;
            };
            if o.dragging_edge() || !o.ready() {
                m.hover.borrow_mut().held();
                None
            } else if let Some(index) = o.take_action() {
                m.actions.borrow().get(index).cloned()
            } else {
                match m.hover.borrow_mut().poll(
                    m.mode.get(),
                    m.prefs.borrow().open_on == OpenOn::Hover,
                    o.hovered(),
                    Instant::now(),
                ) {
                    Some(Decision::Expand) => Some(Action::Expand),
                    Some(Decision::Collapse) => Some(Action::Collapse),
                    None => None,
                }
            }
        };
        if let Some(action) = selection
            && m.choose(action).is_err()
        {
            m.mode.set(Mode::Tucked);
            m.hover.borrow_mut().on_transition(Mode::Tucked);
            let _ = m.render();
        }
    }
    fn shutdown(&self) {
        self.0.token.take();
        self.0.overlay.take();
    }
}
