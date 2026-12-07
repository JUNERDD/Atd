mod pin_actions;
mod service_sync;

use super::{
    desktop_pins::Card,
    pin_input,
    pins_model::{self, Face, Model},
    report_retry::ReportRetry,
    sync_controller::{Data, WidgetSyncController},
    widget_files::{WidgetFiles, find_snapshot, timeline_boundary, timeline_entry},
    windows::Windows,
    z_order::MinimizeHook,
};
use crate::{
    app::module_windows::{Caller, ModuleWindows},
    capabilities::{
        client::Service,
        shell_modules::{Context, Extension, RendererCall, ServiceConnectionChange},
    },
};
use ai_win_core::{
    bridge::generated::widgets::{WidgetCatalogAppAppId, WidgetDeclId, WidgetInstancesRequest},
    capabilities::{
        arbiter::{DeviceArbiter, DeviceResource, Lease},
        surfaces::{
            DocumentToken,
            RendererSurface::{Panel, Settings},
            SurfaceChange, SurfaceEvent,
        },
    },
};
use ai_win_relay::control_stream::ControlReply;
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    path::PathBuf,
    time::{Duration, Instant},
};
use windows::Win32::Foundation::{HWND, POINT};

pub fn cache_path() -> Result<PathBuf, String> {
    if std::env::var_os("AI_AGENT_DATA_DIR").is_some() {
        return Ok(crate::lifecycle::data_dir()?.join("widgets"));
    }
    let local =
        std::env::var_os("LOCALAPPDATA").ok_or("Missing Windows local app data directory.")?;
    let profile = if cfg!(debug_assertions) {
        "com.junerdd.ai.dev"
    } else {
        "com.junerdd.ai"
    };
    Ok(PathBuf::from(local).join(profile).join("widgets"))
}

pub fn register(context: &Context) -> Result<Option<Box<dyn Extension>>, String> {
    let Ok(files) =
        cache_path().and_then(|path| WidgetFiles::new(path).map_err(|error| error.to_string()))
    else {
        return Ok(None);
    };
    if Card::register().is_err() {
        return Ok(None);
    }
    let data = files.current().ok().and_then(|dir| Data::load(dir).ok());
    let api = Service::new(context.relay.clone())?;
    let sync = WidgetSyncController::new(api.clone(), files.clone(), context.wake.clone())?;
    Ok(Some(Box::new(Controller {
        api,
        sync,
        windows: context.windows.clone(),
        devices: context.devices.clone(),
        model: RefCell::new(Model::new(files)),
        data: RefCell::new(data),
        cards: RefCell::default(),
        drag: RefCell::default(),
        _hook: MinimizeHook::new(),
        connected: Cell::new(None),
        closed: Cell::new(false),
        due: Cell::new(Instant::now()),
        report_retry: RefCell::new(ReportRetry::new()),
        dirty: Cell::new(true),
        pending: Cell::new(false),
        sync_again: Cell::new(false),
        report: RefCell::default(),
        rendered: Cell::new(None),
        #[cfg(feature = "win11-widgets-board")]
        board: RefCell::new(super::board_provider::BoardHost::new(context.wake.clone())),
    })))
}

struct PinDrag {
    token: DocumentToken,
    owner: HWND,
    args: Value,
    start: POINT,
    since: Instant,
    ghost: Card,
    _device: Lease,
}

struct Controller {
    api: Service,
    sync: WidgetSyncController,
    windows: ModuleWindows,
    devices: DeviceArbiter,
    model: RefCell<Model>,
    data: RefCell<Option<Data>>,
    cards: RefCell<Windows>,
    drag: RefCell<Option<PinDrag>>,
    _hook: Option<MinimizeHook>,
    connected: Cell<Option<u64>>,
    closed: Cell<bool>,
    due: Cell<Instant>,
    report_retry: RefCell<ReportRetry<WidgetInstancesRequest>>,
    dirty: Cell<bool>,
    pending: Cell<bool>,
    sync_again: Cell<bool>,
    report: RefCell<Option<WidgetInstancesRequest>>,
    rendered: Cell<Option<(Instant, Option<time::OffsetDateTime>)>>,
    #[cfg(feature = "win11-widgets-board")]
    board: RefCell<super::board_provider::BoardHost>,
}

impl Extension for Controller {
    fn calls(&self) -> &[&'static str] {
        &["userApp.pin", "userApp.unpin", "userApp.widgetPreview"]
    }
    fn posts(&self) -> &[&'static str] {
        &["userApp.pinDrag"]
    }

    #[cfg(feature = "win11-widgets-board")]
    fn widget_board_activation(&self) {
        self.board.borrow_mut().recheck();
    }

    fn widgets_available(&self) -> bool {
        !self.closed.get()
    }

    fn start_call(&self, caller: &Caller, name: &str, args: &Value, reply: RendererCall) {
        if !reply.is_active() {
            return;
        }
        if name == "userApp.widgetPreview" {
            match self.data.borrow().as_ref().zip(preview_face(args).ok()) {
                Some((data, (id, face)))
                    if pins_model::declared(data, &id.0, &face)
                        && find_snapshot(&data.sync, &id.0, &face.widget_id.0, face.family)
                            .and_then(timeline_entry)
                            .is_some() =>
                {
                    self.cards
                        .borrow_mut()
                        .preview(&self.windows, data, &id.0, &face, reply);
                }
                _ => reply.complete(Err("No preview of this widget is available.".into())),
            }
            return;
        }
        reply.complete(self.call(caller, name, args));
    }

    fn call(&self, caller: &Caller, method: &str, args: &Value) -> Result<Value, String> {
        if method == "userApp.pin" {
            self.pin(caller.owner, args, None)?;
        } else {
            let id = app_id(args)?;
            self.model.borrow_mut().remove(&id.0)?;
            self.changed();
        }
        Ok(json!({}))
    }

    fn post(&self, caller: &Caller, _: &str, args: &Value) -> Result<(), String> {
        let token = caller
            .token
            .ok_or("The requesting document is unavailable.")?;
        let Some(start) = pin_input::cursor().filter(|_| pin_input::claim_press(caller.owner))
        else {
            return Err("Desktop pin drag requires a recent mouse press in this window.".into());
        };
        let (id, face) = self.candidate(args)?;
        let device = self.devices.claim(&[DeviceResource::ForegroundInput])?;
        let ghost = self.drag_card(caller.owner, start, &id.0, face.as_ref())?;
        self.drag.replace(Some(PinDrag {
            token,
            owner: caller.owner,
            args: args.clone(),
            start,
            since: Instant::now(),
            ghost,
            _device: device,
        }));
        Ok(())
    }

    fn control(&self, frame: &Value, _: &ControlReply) {
        if frame["type"] == "invalidate"
            && matches!(frame["scope"].as_str(), Some("widgets" | "apps"))
        {
            self.due.set(Instant::now());
            if self.pending.get() {
                self.sync_again.set(true);
            }
        }
    }

    fn service_connection(&self, change: ServiceConnectionChange) {
        match change {
            ServiceConnectionChange::Connected(id) => self.connected.set(Some(id)),
            ServiceConnectionChange::Disconnected(id) if self.connected.get() == Some(id) => {
                self.connected.set(None)
            }
            _ => return,
        }
        self.report.take();
        self.report_retry.borrow_mut().clear();
        self.due.set(Instant::now());
        if self.pending.get() {
            self.sync_again.set(true);
        }
    }

    fn surface_event(&self, event: &SurfaceEvent) {
        if matches!(
            event.change,
            SurfaceChange::Ready(_)
                | SurfaceChange::AppearanceChanged
                | SurfaceChange::DisplayChanged
        ) {
            self.rendered.set(None);
            self.dirty.set(true);
        }
    }

    fn tick(&self) {
        if self.closed.get() {
            return;
        }
        self.finish_drag();
        let actions = self.cards.borrow_mut().tick();
        for action in actions {
            self.act(action);
        }
        #[cfg(feature = "win11-widgets-board")]
        {
            let locale = self
                .windows
                .widget_environment()
                .map(|(_, locale)| locale)
                .unwrap_or_default();
            self.board
                .borrow_mut()
                .tick(self.data.borrow().as_ref(), &self.windows, locale);
        }
        self.sync();
        if self.dirty.replace(false) {
            let state = self.model.borrow().state();
            for surface in [Panel, Settings] {
                let _ = self
                    .windows
                    .publish_state(surface, "userApp.pins", state.clone());
            }
        }
        let now = time::OffsetDateTime::now_utc();
        if self.rendered.get().is_none_or(|(rendered, boundary)| {
            boundary.is_some_and(|date| date <= now)
                || rendered.elapsed() >= Duration::from_secs(30)
        }) && let Some(data) = self.data.borrow().as_ref()
            && self.windows.widget_environment().is_ok()
        {
            let model = self.model.borrow();
            let boundary = model
                .items()
                .iter()
                .filter_map(|pin| {
                    let face = pin.widget.as_ref()?;
                    let snapshot =
                        find_snapshot(&data.sync, &pin.app_id.0, &face.widget_id.0, face.family)?;
                    timeline_boundary(snapshot, now)
                })
                .min();
            self.cards
                .borrow_mut()
                .reconcile(&self.windows, model.items(), data);
            self.rendered.set(Some((Instant::now(), boundary)));
        }
    }

    fn shutdown(&self) {
        self.closed.set(true);
        self.drag.take();
        self.cards.take();
        #[cfg(feature = "win11-widgets-board")]
        self.board.borrow_mut().close();
    }
}

impl Controller {
    fn changed(&self) {
        self.dirty.set(true);
        self.rendered.set(None);
    }
}

fn app_id(args: &Value) -> Result<WidgetCatalogAppAppId, String> {
    WidgetCatalogAppAppId::try_from(args["appId"].as_str().unwrap_or_default().to_owned())
        .map_err(|_| "Invalid desktop widget app ID.".into())
}

fn preview_face(args: &Value) -> Result<(WidgetCatalogAppAppId, Face), String> {
    let id = app_id(args)?;
    let face: Face =
        serde_json::from_value(json!({ "widgetId":args["widgetId"], "family":args["family"] }))
            .map_err(|_| "Invalid desktop widget preview.")?;
    WidgetDeclId::try_from(face.widget_id.0.clone())
        .map_err(|_| "Invalid desktop widget preview.")?;
    Ok((id, face))
}
