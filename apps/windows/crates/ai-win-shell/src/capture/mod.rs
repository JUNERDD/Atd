mod attachment;
#[cfg(windows)]
mod capture_text;
#[cfg(windows)]
mod clipboard_image;
#[cfg(windows)]
mod display_freeze;
#[cfg(windows)]
mod edit_cache;
mod editor;
#[cfg(windows)]
mod editor_stages;
#[cfg(windows)]
mod encode;
#[cfg_attr(not(windows), allow(dead_code))]
mod long_screenshot;
#[cfg_attr(not(windows), allow(dead_code))]
mod ocr;
mod picker;
#[cfg(windows)]
mod pinned_window;
pub(crate) mod preferences;
#[cfg(windows)]
mod save;
#[cfg(windows)]
pub(super) use save::stage as stage_image;
#[cfg_attr(not(windows), allow(dead_code))]
mod scroll;
#[cfg(windows)]
mod stages;
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) mod texture;

#[cfg(windows)]
use {
    super::{
        hotkeys::keyboard_handoff::on_input_desktop as interactive,
        recording::{self, Recorder},
    },
    crate::{
        app::module_windows::{Caller, ModuleWindows},
        capabilities::{
            client::Service,
            shell_modules::{Context, Extension, RendererCall},
        },
        win32::Surface,
    },
    ai_win_core::capabilities::{
        arbiter::{DeviceArbiter, DeviceResource, Lease},
        surfaces::{DocumentToken, RendererSurface::Panel},
    },
    ai_win_relay::{Endpoint, RelayState},
    display_freeze::Freeze,
    serde_json::{Value, json},
    std::{
        cell::RefCell,
        sync::Arc,
        time::{Duration, Instant},
    },
    windows::{
        Graphics::Capture::{GraphicsCaptureItem, GraphicsCaptureSession},
        Security::Authorization::AppCapabilityAccess::AppCapabilityAccessStatus,
        Win32::Foundation::{E_ABORT, E_ACCESSDENIED, E_POINTER},
    },
    windows_future::{AsyncStatus, IAsyncOperation},
};

#[cfg(windows)]
pub(super) fn supported() -> bool {
    GraphicsCaptureSession::IsSupported().unwrap_or(false)
}
#[cfg(windows)]
pub(super) fn register(ctx: &Context) -> Result<Option<Box<dyn Extension>>, String> {
    let Ok(api) = Service::new(ctx.relay.clone()) else {
        return Ok(None);
    };
    Ok(Some(Box::new(Capture {
        recorder: Recorder::new(ctx),
        preferences: RefCell::default(),
        preferences_loaded: std::cell::Cell::default(),
        location_pick: RefCell::default(),
        windows: ctx.windows.clone(),
        devices: ctx.devices.clone(),
        relay: ctx.relay.clone(),
        api,
        wake: ctx.wake.clone(),
        text_commands: RefCell::default(),
        edit_cache: RefCell::default(),
        request: RefCell::default(),
        pin: RefCell::default(),
    })))
}
#[cfg(windows)]
fn cancelled() -> Value {
    json!({"ok":false,"reason":"cancelled"})
}
#[cfg(windows)]
fn refused() -> Value {
    json!({"ok":false,"reason":"notPermitted"})
}

#[cfg(windows)]
enum Stage {
    BeginChoosing,
    SourceChoice(picker::start::Choice),
    SystemPicker,
    Choosing(
        IAsyncOperation<GraphicsCaptureItem>,
        crate::app::module_windows::overlays::PickerOrder,
    ),
    Border(
        GraphicsCaptureItem,
        IAsyncOperation<AppCapabilityAccessStatus>,
    ),
    Frame(Freeze),
    VerifyControls {
        pixels: Option<texture::Pixels>,
        pending: picker::elements::Verification,
    },
    Region(picker::RegionPick),
    Loading(attachment::Loading),
    Cached(Option<editor::HistorySnapshot>),

    Editing(editor::Editor),
    Scrolling(scroll::Scroll, editor::ScrollReview),
    Encoding(save::Encoded),
    Delivering(crate::app::module_windows::capture_delivery::Receipt),
}
#[cfg(windows)]
impl Stage {
    fn cancel(&self) {
        match self {
            Self::Choosing(op, _) => {
                let _ = op.Cancel();
            }
            Self::Border(_, op) => {
                let _ = op.Cancel();
            }
            Self::BeginChoosing
            | Self::SystemPicker
            | Self::SourceChoice(_)
            | Self::Encoding(_)
            | Self::Delivering(_)
            | Self::Loading(_)
            | Self::Cached(_)
            | Self::Editing(_)
            | Self::Frame(_)
            | Self::VerifyControls { .. }
            | Self::Region(_)
            | Self::Scrolling(..) => {}
        }
    }
}
#[cfg(windows)]
struct Request {
    record: bool,
    can_scroll: bool,
    allow_launch: bool,
    from_composer: bool,
    copy_failed: bool,
    allow_text: bool,
    launch: Option<super::island::command_options::Launch>,
    command_choice: Option<capture_text::CommandPicker>,
    long: bool,
    source: Option<GraphicsCaptureItem>,
    crop: Option<picker::Area>,
    verified: Option<picker::elements::Source>,
    source_resource: Option<String>,
    history: Option<editor::HistorySnapshot>,
    token: DocumentToken,
    endpoint: Endpoint,
    lifetime: std::rc::Rc<crate::app::module_windows::capture_delivery::CaptureReservation>,
    lease: Lease,
    reply: RendererCall,
    deadline: Instant,
    stage: Stage,
    text: Option<capture_text::Session>,
}
#[cfg(windows)]
struct Capture {
    preferences_loaded: std::cell::Cell<bool>,
    preferences: RefCell<preferences::Store>,
    location_pick: RefCell<Option<preferences::Pending>>,
    recorder: Recorder,
    windows: ModuleWindows,
    devices: DeviceArbiter,
    api: Service,
    wake: Arc<dyn Fn() + Send + Sync>,
    text_commands: RefCell<capture_text::Commands>,
    edit_cache: RefCell<edit_cache::EditCache>,
    relay: Arc<RelayState>,
    request: RefCell<Option<Request>>,
    pin: RefCell<Option<(DocumentToken, pinned_window::PinnedWindow)>>,
}
#[cfg(windows)]
impl Extension for Capture {
    fn posts(&self) -> &[&'static str] {
        &[
            "screenshotPreferences.set",
            "glowEffects.set",
            "resultMarkdown.set",
        ]
    }
    fn post(&self, caller: &Caller, name: &str, args: &Value) -> Result<(), String> {
        self.preferences_post(caller, name, args)
    }
    fn calls(&self) -> &[&'static str] {
        &[
            "saveLocation.state",
            "saveLocation.pick",
            "saveLocation.set",
            "screenshot.capture",
            "screenshot.edit",
            "screenshotToolbar.set",
            "captureText.progress",
        ]
    }
    fn start_call(&self, caller: &Caller, method: &str, args: &Value, reply: RendererCall) {
        self.load_preferences();
        if method.starts_with("saveLocation.") {
            self.save_location(caller, method, args, reply);
            return;
        }
        if matches!(method, "screenshotToolbar.set" | "captureText.progress") {
            if reply.is_active() {
                reply.complete(self.text_call(caller, method, args));
            }
            return;
        }
        if !matches!(method, "screenshot.capture" | "screenshot.edit")
            || caller.surface != Surface::Panel
            || !self.windows.admits(caller)
            || !reply.is_active()
        {
            reply.complete(Err("Capture is unavailable from this document.".into()));
            return;
        }
        let record = args["mode"] == "record";
        if record && !recording::supported() {
            reply.complete(Err("Recording is unavailable.".into()));
            return;
        }
        if !interactive() || (method == "screenshot.capture" && !supported()) {
            reply.complete(Ok(refused()));
            return;
        }
        let start = (|| {
            let token = caller.token.ok_or("Panel is starting.")?;
            let endpoint = self.api.endpoint()?;
            let lifetime = self.windows.capture_document_life(token, &endpoint)?;
            let lease = self.devices.claim(&[DeviceResource::ScreenCapture])?;
            self.windows.protect_capture_windows()?;
            let source_resource = if method == "screenshot.edit" {
                Some(
                    args["resourceId"]
                        .as_str()
                        .ok_or("Missing image attachment.")?
                        .to_owned(),
                )
            } else {
                None
            };
            let stage = if let Some(id) = &source_resource {
                if let Some(history) = self.edit_cache.borrow_mut().lookup(token, &endpoint, id) {
                    Stage::Cached(Some(history))
                } else {
                    Stage::Loading(attachment::Loading::start(
                        &self.relay,
                        self.api.clone(),
                        endpoint.clone(),
                        id,
                    )?)
                }
            } else if record {
                Stage::SystemPicker
            } else {
                Stage::BeginChoosing
            };
            Ok((token, endpoint, lifetime, lease, stage, source_resource))
        })();
        match start {
            Err(e) => reply.complete(Err(e)),
            Ok((token, endpoint, lifetime, lease, stage, source_resource)) => {
                self.request.replace(Some(Request {
                    record,
                    copy_failed: false,
                    from_composer: args["fromComposer"].as_bool() == Some(true),
                    can_scroll: method == "screenshot.capture"
                        && args["purpose"] == "capture"
                        && !record,
                    allow_launch: method == "screenshot.capture"
                        && args["purpose"] == "capture"
                        && !record,
                    allow_text: method == "screenshot.edit" || args["purpose"] == "capture",
                    launch: None,
                    command_choice: None,
                    source: None,
                    crop: None,
                    verified: None,
                    source_resource,
                    history: None,
                    long: false,
                    token,
                    endpoint,
                    lifetime,
                    lease,
                    reply,
                    stage,
                    deadline: Instant::now() + Duration::from_secs(120),
                    text: None,
                }));
            }
        }
    }
    fn tick(&self) {
        self.load_preferences();
        self.advance_location();
        if interactive() {
            self.edit_cache
                .borrow_mut()
                .retain_scope(self.windows.document(Panel), self.relay.endpoint().as_ref());
        } else {
            self.edit_cache.borrow_mut().retain_scope(None, None);
        }
        if self.pin.borrow().as_ref().is_some_and(|(token, pin)| {
            pin.closed() || self.windows.document(Panel) != Some(*token) || !interactive()
        }) {
            self.pin.take();
        }
        self.recorder.tick();
        let request = self.request.take();
        if let Some(r) = request {
            self.advance(r);
        }
    }
    fn shutdown(&self) {
        self.cancel_location();
        self.edit_cache.borrow_mut().retain_scope(None, None);
        self.pin.take();
        self.recorder.cancel();
        if let Some(mut r) = self.request.take() {
            self.close_text(&mut r);
            r.stage.cancel();
            r.reply.complete(Ok(cancelled()));
        }
    }
}
