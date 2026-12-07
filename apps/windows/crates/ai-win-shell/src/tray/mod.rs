mod actions;
mod command;
mod icon;
mod indicator;
mod menu;
mod model;
mod plugin_status_items;
mod runtimes;
mod window;

use crate::{
    app::module_windows::{Caller, ModuleWindows},
    capabilities::shell_modules::{Context, Extension, ServiceConnectionChange},
};
use ai_win_core::{
    bridge::generated::native::StatusItemsSetParams,
    capabilities::surfaces::{DocumentToken, RendererSurface, SurfaceChange, SurfaceEvent},
};
use ai_win_relay::{RelayState, control_stream::ControlReply};
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    sync::Arc,
    time::{Duration, Instant},
};

use icon::{Appearance, Mark};
use indicator::{Indicator, MAIN_ID};
use plugin_status_items::Item;
use window::{Event, Receiver};

const PANEL: RendererSurface = RendererSurface::Panel;
const THEME_POLL: Duration = Duration::from_secs(1);

pub(super) fn register(context: &Context) -> Result<Option<Box<dyn Extension>>, String> {
    let worker = runtimes::Worker::start(context.relay.clone(), context.wake.clone()).ok();
    Ok(Some(Box::new(Tray {
        relay: context.relay.clone(),
        windows: context.windows.clone(),
        wake: context.wake.clone(),
        session: RefCell::default(),
        desired: RefCell::default(),
        who: Cell::default(),
        tips: Cell::default(),
        counts: Cell::default(),
        connection: Cell::default(),
        service_id: RefCell::default(),
        next_sync: Cell::new(Instant::now()),
        next_list: Cell::new(Instant::now()),
        worker,
        pending_command: RefCell::default(),
        runtimes: RefCell::default(),
    })))
}

struct Tray {
    relay: Arc<RelayState>,
    windows: ModuleWindows,
    wake: Arc<dyn Fn() + Send + Sync>,
    session: RefCell<Option<Session>>,
    desired: RefCell<Vec<Item>>,
    who: Cell<Option<DocumentToken>>,
    tips: Cell<bool>,
    counts: Cell<(u64, u64)>,
    connection: Cell<Option<u64>>,
    service_id: RefCell<Option<String>>,
    next_sync: Cell<Instant>,
    next_list: Cell<Instant>,
    worker: Option<runtimes::Worker>,
    pending_command: RefCell<Option<command::Pending>>,
    runtimes: RefCell<Vec<runtimes::Runtime>>,
}

struct Session {
    main: Indicator,
    plugins: Vec<(Item, Indicator)>,
    // Receives Shell callbacks and outlives the indicators it owns.
    receiver: Receiver,
    next_icon: u16,
}

impl Session {
    fn create(wake: Arc<dyn Fn() + Send + Sync>) -> Result<Self, String> {
        let receiver = Receiver::create(wake)?;
        Ok(Self {
            main: Indicator::new(receiver.hwnd(), MAIN_ID, None),
            plugins: Vec::new(),
            receiver,
            next_icon: MAIN_ID + 1,
        })
    }

    fn update_plugins(&mut self, desired: &[Item], theme: Appearance, refresh: bool) {
        self.plugins
            .retain(|(item, _)| desired.iter().any(|candidate| candidate.id == item.id));
        for item in desired {
            if let Some((old, icon)) = self.plugins.iter_mut().find(|(old, _)| old.id == item.id) {
                icon.synchronize(
                    Mark::Plugin(item.symbol),
                    theme,
                    &item.tip,
                    refresh || *old != *item,
                );
                *old = item.clone();
            } else if let Some(next) = self.next_icon.checked_add(1) {
                let mut icon = Indicator::new(self.receiver.hwnd(), self.next_icon, Some(&item.id));
                self.next_icon = next;
                icon.synchronize(Mark::Plugin(item.symbol), theme, &item.tip, true);
                self.plugins.push((item.clone(), icon));
            }
        }
    }
}

impl Extension for Tray {
    fn calls(&self) -> &[&'static str] {
        &["statusItems.set", "panelModal.setAvailable"]
    }

    fn call(&self, caller: &Caller, name: &str, params: &Value) -> Result<Value, String> {
        let token = caller
            .token
            .ok_or("The panel document is no longer ready.")?;
        if self.who.replace(Some(token)) != Some(token) {
            self.desired.borrow_mut().clear();
            self.tips.set(false);
        }
        match name {
            "statusItems.set" => {
                let list: StatusItemsSetParams = serde_json::from_value(params.clone())
                    .map_err(|_| "Invalid plugin status items.")?;
                self.desired.replace(plugin_status_items::items(list));
            }
            "panelModal.setAvailable" => self
                .tips
                .set(params["available"].as_bool().unwrap_or(false)),
            _ => return Err("Unknown notification area call.".into()),
        }
        self.next_sync.set(Instant::now());
        (self.wake)();
        Ok(json!({}))
    }

    fn service_connection(&self, change: ServiceConnectionChange) {
        match change {
            ServiceConnectionChange::Connected(generation) => self.connection.set(Some(generation)),
            ServiceConnectionChange::Disconnected(generation)
                if self.connection.get() == Some(generation) =>
            {
                self.connection.set(None);
                self.pending_command.take();
            }
            ServiceConnectionChange::Disconnected(_) => return,
        }
        self.counts.set((0, 0));
        self.runtimes.borrow_mut().clear();
        self.next_sync.set(Instant::now());
        self.next_list.set(Instant::now());
        self.observe_endpoint();
    }

    fn control(&self, frame: &Value, reply: &ControlReply) {
        if self.connection.get() != Some(reply.generation()) {
            return;
        }
        self.observe_endpoint();
        if frame["type"] == "status" {
            let (Some(running), Some(attention)) =
                (frame["running"].as_u64(), frame["attention"].as_u64())
            else {
                return;
            };
            self.counts.set((running, attention));
            self.next_sync.set(Instant::now());
        }
        if frame["type"] == "invalidate" && frame["scope"] == "extensions" {
            self.next_list.set(Instant::now());
        }
    }

    fn surface_event(&self, event: &SurfaceEvent) {
        if event.surface != PANEL {
            return;
        }
        if matches!(event.change, SurfaceChange::Closed)
            || matches!(event.change, SurfaceChange::Invalidated(token) if Some(token) == self.who.get())
        {
            self.who.set(None);
            self.desired.borrow_mut().clear();
            self.tips.set(false);
            self.next_sync.set(Instant::now());
        }
    }

    fn tick(&self) {
        self.update_status();
        if self.windows.owner(PANEL).is_err() {
            return;
        }
        let now = Instant::now();
        let repaint = now >= self.next_sync.get();
        if repaint {
            self.next_sync.set(now + THEME_POLL);
            if self.session.borrow().is_none()
                && let Ok(session) = Session::create(self.wake.clone())
            {
                self.session.replace(Some(session));
            }
        }
        let Some((rebuild, events)) = self
            .session
            .borrow()
            .as_ref()
            .map(|session| session.receiver.take_events())
        else {
            return;
        };
        if repaint || rebuild {
            self.refresh(rebuild);
        }
        for event in events {
            self.event(event);
        }
    }

    fn shutdown(&self) {
        self.session.take();
    }
}

impl Tray {
    fn observe_endpoint(&self) {
        let endpoint = self.connection.get().and_then(|_| self.relay.endpoint());
        let identity = endpoint.as_ref().map(|ep| ep.service_id().to_owned());
        if *self.service_id.borrow() != identity {
            self.service_id.replace(identity);
            self.counts.set((0, 0));
            self.runtimes.borrow_mut().clear();
            self.next_sync.set(Instant::now());
            self.next_list.set(Instant::now());
        }
    }

    fn update_status(&self) {
        self.observe_endpoint();
        let endpoint = self.connection.get().and_then(|_| self.relay.endpoint());
        if let Some(worker) = &self.worker {
            for update in worker.results() {
                self.apply_worker_update(endpoint.as_ref(), update);
            }
            if let Some((endpoint, generation)) = endpoint.zip(self.connection.get())
                && Instant::now() >= self.next_list.get()
            {
                worker.refresh(endpoint, generation);
                self.next_list.set(Instant::now() + Duration::from_secs(30));
            }
        }
    }

    fn refresh(&self, force: bool) {
        let mut session = self.session.borrow_mut();
        let Some(session) = session.as_mut() else {
            return;
        };
        let theme = Appearance::read();
        let available = self.service_id.borrow().is_some();
        let (running, attention) = self.counts.get();
        let tip = self.tooltip(available, running, attention);
        let mark = Mark::Main(model::status(available, running, attention));
        session.main.synchronize(mark, theme, &tip, force);
        // Disconnecting also invalidates plugin commands that can no longer be routed.
        let desired = self.desired.borrow();
        session.update_plugins(if available { &desired } else { &[] }, theme, force);
    }

    fn tooltip(&self, available: bool, running: u64, attention: u64) -> String {
        let locale = self.windows.locale();
        let title = if cfg!(debug_assertions) {
            "Atd Dev"
        } else {
            "Atd"
        };
        if !available {
            return format!(
                "{title} · {}",
                locale.text("status.unavailable").unwrap_or_default()
            );
        }
        let running = locale
            .text("status.running")
            .unwrap_or_default()
            .replace("%lld", &running.to_string());
        let attention = locale
            .text("status.attention")
            .unwrap_or_default()
            .replace("%lld", &attention.to_string());
        format!("{title} · {running} · {attention}")
    }

    fn event(&self, event: Event) {
        match event {
            Event::Select(MAIN_ID) => {
                if let Ok(panel) = self.windows.owner(PANEL) {
                    let _ = if panel.visible {
                        self.windows.hide(PANEL)
                    } else {
                        self.windows.show(PANEL, true)
                    };
                }
            }
            Event::Context(MAIN_ID) => {
                if let Some((action, connection)) = self.menu() {
                    self.dispatch(action, connection);
                }
            }
            Event::Select(id) => {
                let item = self.session.borrow().as_ref().and_then(|state| {
                    state
                        .plugins
                        .iter()
                        .find(|(_, icon)| icon.id() == id)
                        .map(|(item, _)| item.clone())
                });
                if let Some(item) = item {
                    self.click_plugin(item);
                }
            }
            Event::Context(_) => {}
        }
    }
}
