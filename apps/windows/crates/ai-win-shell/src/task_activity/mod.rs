mod card;
mod model;
mod state;
mod worker;

use crate::{
    app::module_windows::{Caller, ModuleWindows, overlays::Overlay},
    capabilities::shell_modules::{Context, Extension, ServiceConnectionChange},
};
use ai_win_core::{
    bridge::generated::task_activity::TaskActivitySnapshotWire as Snapshot,
    capabilities::surfaces::{DocumentToken, RendererSurface, SurfaceChange, SurfaceEvent},
};
use ai_win_relay::{RelayState, control_stream::ControlReply};
use serde_json::Value;
use std::{
    cell::{Cell, RefCell},
    rc::{Rc, Weak},
    sync::Arc,
};

use model::{Action, Page};
use state::State;
use worker::Worker;

const PANEL: RendererSurface = RendererSurface::Panel;

thread_local! {
    static INSTANCE: RefCell<Weak<Controller>> = const { RefCell::new(Weak::new()) };
}

pub(super) fn register(context: &Context) -> Result<Option<Box<dyn Extension>>, String> {
    let Ok(worker) = Worker::start(context.relay.clone(), context.wake.clone()) else {
        return Ok(None);
    };
    let controller = Rc::new(Controller {
        windows: context.windows.clone(),
        relay: context.relay.clone(),
        worker,
        view: RefCell::default(),
        state: RefCell::default(),
        connection: Cell::default(),
    });
    INSTANCE.with(|slot| slot.replace(Rc::downgrade(&controller)));
    Ok(Some(Box::new(ExtensionAdapter(controller))))
}

pub(super) fn available(windows: &ModuleWindows) -> bool {
    windows.document(PANEL).is_some()
        && INSTANCE.with(|slot| {
            slot.borrow()
                .upgrade()
                .is_some_and(|controller| controller.state.borrow().service.is_some())
        })
}

pub(super) fn open(windows: &ModuleWindows, document: DocumentToken) -> Result<(), String> {
    if document.surface() != PANEL || windows.document(PANEL) != Some(document) {
        return Err("The task panel is unavailable.".into());
    }
    let controller = INSTANCE
        .with(|slot| slot.borrow().upgrade())
        .ok_or("Task activity is unavailable.")?;
    controller.open(document)
}

struct Controller {
    windows: ModuleWindows,
    relay: Arc<RelayState>,
    worker: Worker,
    view: RefCell<Option<View>>,
    state: RefCell<State>,
    connection: Cell<Option<u64>>,
}

struct View {
    document: DocumentToken,
    overlay: Rc<Overlay>,
    page: Page,
    actions: Vec<Action>,
    last: Option<String>,
}

struct ExtensionAdapter(Rc<Controller>);

impl Extension for ExtensionAdapter {
    fn service_connection(&self, change: ServiceConnectionChange) {
        match change {
            ServiceConnectionChange::Connected(generation) => {
                if self.0.connection.replace(Some(generation)) != Some(generation) {
                    self.0.disconnected();
                }
            }
            ServiceConnectionChange::Disconnected(generation)
                if self.0.connection.get() == Some(generation) =>
            {
                self.0.connection.set(None);
                self.0.disconnected();
            }
            ServiceConnectionChange::Disconnected(_) => {}
        }
    }

    fn control(&self, frame: &Value, reply: &ControlReply) {
        if self.0.connection.get() != Some(reply.generation()) {
            return;
        }
        if frame["type"] != "task.activity" || !reply.is_connected() {
            return;
        }
        let Some(endpoint) = self.0.relay.endpoint() else {
            return;
        };
        let Ok(snapshot) = serde_json::from_value::<Snapshot>(frame["snapshot"].clone()) else {
            return;
        };
        if snapshot.service_id.0 != endpoint.service_id() {
            return;
        }
        self.0.receive(snapshot, endpoint, reply);
    }

    fn surface_event(&self, event: &SurfaceEvent) {
        if event.surface != PANEL {
            return;
        }
        match event.change {
            SurfaceChange::Closed => {
                self.0.close();
                self.0.state.borrow_mut().shown = None;
            }
            SurfaceChange::Invalidated(token) => {
                let owner = self.0.view.borrow().as_ref().map(|view| view.document);
                if owner == Some(token) {
                    self.0.close();
                }
                self.0.state.borrow_mut().shown = None;
            }
            SurfaceChange::AppearanceChanged | SurfaceChange::DisplayChanged => {
                if let Some(view) = self.0.view.borrow_mut().as_mut() {
                    view.last = None;
                }
            }
            _ => {}
        }
    }

    fn shown_task(&self, _: &Caller, task: Option<&str>) {
        self.0.state.borrow_mut().shown = task.map(str::to_owned);
    }

    fn tick(&self) {
        self.0.tick();
    }

    fn shutdown(&self) {
        self.0.close();
        self.0.state.borrow_mut().service.take();
    }
}
