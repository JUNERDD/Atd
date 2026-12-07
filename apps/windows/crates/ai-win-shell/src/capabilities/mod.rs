mod actions;
pub(crate) use actions::write_download;
mod artifact_actions;
mod cancellation;
pub(crate) mod client;
mod clipboard;
mod computer;
mod control;
pub(crate) mod file_dialogs;
mod host_report;
mod launch_approvals;
#[cfg(test)]
mod registration_tests;
pub mod shell_modules;
mod speech;
mod surfaces;
mod system_integration;

use self::{
    client::{Service, string},
    launch_approvals::Approvals,
    shell_modules::{Context, Domain, ShellModules},
    speech::Speech,
};
use crate::{
    app::module_windows::{Caller, ModuleWindows},
    diagnostics,
};
use ai_win_core::{
    capabilities::arbiter::{DeviceArbiter, DeviceResource, Lease},
    diagnostics::ring::InlineDecisionRing,
};
use ai_win_relay::{
    RelayState,
    control_inbox::ComputerInbox,
    control_stream::{ControlAnnouncements, ControlEvent, ControlStreamClient},
};
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    path::PathBuf,
    sync::{Arc, mpsc},
};
use windows::Win32::Foundation::HWND;

pub struct Host {
    diagnostics: diagnostics::jobs::Jobs,
    api: Service,
    health: crate::lifecycle::ServiceHealth,
    devices: DeviceArbiter,
    dir: PathBuf,
    voice: Speech,
    was_speaking: Cell<bool>,
    approvals: Approvals,
    modules: ShellModules,
    control: ControlStreamClient,
    proxy: RefCell<(std::time::Instant, Option<Value>)>,
    announced: RefCell<ControlAnnouncements>,
    computer_inbox: ComputerInbox,
    closed: Cell<bool>,
    inbox: mpsc::Receiver<ControlEvent>,
    calls: cancellation::Calls,
    ring: RefCell<InlineDecisionRing<128>>,
}

impl Host {
    pub fn new(
        relay: Arc<RelayState>,
        data_dir: PathBuf,
        health: crate::lifecycle::ServiceHealth,
        windows: ModuleWindows,
        wake: Arc<dyn Fn() + Send + Sync>,
    ) -> Result<Self, String> {
        let ctx = Context {
            devices: DeviceArbiter::default(),
            relay: relay.clone(),
            windows,
            wake: wake.clone(),
        };
        let api = Service::new(ctx.relay.clone())?;
        let devices = ctx.devices.clone();
        let modules = ShellModules::register(
            &ctx,
            &[
                (Domain::Surfaces, surfaces::REGISTRATIONS),
                (Domain::Computer, computer::REGISTRATIONS),
                (Domain::SystemIntegration, system_integration::REGISTRATIONS),
            ],
        )?;
        let (tx, inbox) = mpsc::sync_channel(64);
        let calls = cancellation::Calls::default();
        let tracker = calls.clone();
        let proxy = crate::lifecycle::system_proxy::frame();
        let mut announcement = modules.announcements();
        announcement.system_proxy = proxy.clone();
        let wake = ctx.wake.clone();
        let computer_inbox = ComputerInbox::default();
        let computer = computer_inbox.clone();
        let has_computer = modules.has_computer();
        let control = ControlStreamClient::start(&relay, announcement.clone(), move |event| {
            if computer.observe(&event, has_computer) {
                wake();
                return;
            }
            if !tracker.observe(&event) {
                wake();
                return;
            }
            if let Err(mpsc::TrySendError::Full(ControlEvent::Frame { frame, reply })) =
                tx.try_send(event)
            {
                if let Some(id) = frame["call"]["id"].as_str() {
                    tracker.finish(reply.generation(), id);
                }
                control::busy(&frame, &reply);
            }
            wake();
        });
        Ok(Self {
            diagnostics: diagnostics::jobs::Jobs::new(relay),
            api,
            health,
            devices,
            dir: data_dir,
            voice: Speech::default(),
            was_speaking: Cell::new(false),
            approvals: Approvals::default(),
            modules,
            control,
            computer_inbox,
            announced: RefCell::new(announcement),
            closed: Cell::new(false),
            proxy: RefCell::new((std::time::Instant::now(), proxy)),
            inbox,
            calls,
            ring: RefCell::default(),
        })
    }

    pub(crate) fn claim(&self, kind: DeviceResource) -> Result<Lease, String> {
        self.devices.claim(&[kind]).map_err(str::to_owned)
    }

    pub fn call_from(
        &self,
        caller: &Caller,
        panel_visible: bool,
        method: &str,
        params: &Value,
    ) -> Result<Value, String> {
        if self.modules.has_call(method) {
            return self.modules.call(caller, method, params);
        }
        self.call(caller.owner, panel_visible, method, params)
    }

    fn call(
        &self,
        owner: HWND,
        _panel_visible: bool,
        method: &str,
        params: &Value,
    ) -> Result<Value, String> {
        match method {
            "clipboard.read" => {
                let _lease = self.claim(DeviceResource::Clipboard)?;
                Ok(json!({"text":clipboard::read(owner)?}))
            }
            "clipboard.write" | "share.text" => {
                let _lease = self.claim(DeviceResource::Clipboard)?;
                let value = string(params, "text")?;
                if method == "share.text" && value.trim().is_empty() {
                    return Err("Enter text to share".into());
                }
                clipboard::write(owner, value)?;
                Ok(json!({}))
            }
            "speech.speak" => {
                self.voice.speak(string(params, "text")?)?;
                Ok(json!({}))
            }
            "speech.stop" => {
                self.voice.stop()?;
                Ok(json!({}))
            }
            "link.open" => actions::link(owner, string(params, "url")?, None),
            "approval.request" => self.approval(owner, params, || true),
            "artifact" => {
                let mut resources = vec![DeviceResource::Dialog];
                if params["operation"] == "copyPath" {
                    resources.push(DeviceResource::Clipboard);
                }
                let _lease = self.devices.claim(&resources)?;
                artifact_actions::perform(owner, &self.api, &self.dir, params)
            }
            "files.pick" | "files.pickFolder" => {
                let _lease = self.claim(DeviceResource::Dialog)?;
                let folders = method == "files.pickFolder";
                let paths = file_dialogs::pick(owner, &Value::Null, true, folders)?;
                if folders {
                    self.api.folders(&paths)
                } else {
                    self.api.imported(&paths, false)
                }
            }
            "files.save" => {
                let _lease = self.claim(DeviceResource::Dialog)?;
                actions::save(owner, params, true)
            }
            "diagnostics.shellReport" => Ok(self.report()),
            _ => Err("This native call is unavailable".into()),
        }
    }

    fn approval(
        &self,
        owner: HWND,
        params: &Value,
        active: impl Fn() -> bool,
    ) -> Result<Value, String> {
        let Ok(_lease) = self.claim(DeviceResource::Dialog) else {
            return Ok(json!({"approved":false,"reason":"busy"}));
        };
        self.approvals.request(owner, &self.api, params, active)
    }

    pub fn user_call(
        &self,
        owner: HWND,
        app_id: &str,
        method: &str,
        params: &Value,
    ) -> Result<Value, String> {
        match method {
            "clipboard.write" => self.call(owner, false, method, params),
            "link.open" => {
                let _lease = self.claim(DeviceResource::Dialog)?;
                actions::link(owner, string(params, "url")?, Some(app_id))
            }
            "files.pick" => {
                let _lease = self.claim(DeviceResource::Dialog)?;
                actions::picked_for_user_app(owner, params)
            }
            "files.save" => {
                let _lease = self.claim(DeviceResource::Dialog)?;
                actions::save(owner, params, false)
            }
            _ => Err("Unknown user app operation".into()),
        }
    }

    pub fn drop_importer(&self) -> impl Fn(&[PathBuf]) -> Result<Value, String> + Send + 'static {
        let api = self.api.clone();
        move |paths| api.import_drop(paths)
    }

    pub fn tick(
        &self,
        owner: HWND,
        panel_visible: bool,
        present: impl Fn(&Value) -> bool,
    ) -> Vec<(String, Value)> {
        self.diagnostics.drain();
        if self.closed.get() {
            return Vec::new();
        }
        self.drain_control(owner, panel_visible, present);
        self.modules.tick();
        self.refresh_announcements();
        let mut events = Vec::new();
        let active = self.voice.speaking();
        if self.was_speaking.replace(active) != active {
            events.push(("speech.state".into(), json!({"speaking":active})));
        }
        events
    }
    pub fn post_from(&self, caller: &Caller, method: &str, params: &Value) -> Result<(), String> {
        self.modules.post(caller, method, params)
    }

    pub fn surface_event(&self, event: ai_win_core::capabilities::surfaces::SurfaceEvent) {
        if !self.closed.get() {
            self.modules.surface_event(&event);
        }
    }

    pub fn shutdown(&self) {
        if self.closed.replace(true) {
            return;
        }
        self.calls.close();
        self.computer_inbox.close();
        for event in self.computer_inbox.drain() {
            self.modules.computer(event);
        }
        self.modules.shutdown();
    }

    fn refresh_announcements(&self) {
        let mut last = self.proxy.borrow_mut();
        if last.0.elapsed() >= std::time::Duration::from_secs(10) {
            *last = (
                std::time::Instant::now(),
                crate::lifecycle::system_proxy::frame(),
            );
        }
        let mut observed = self.modules.announcements();
        observed.system_proxy = last.1.clone();
        let mut previous = self.announced.borrow_mut();
        if observed != *previous {
            self.control.update(observed.clone());
            *previous = observed;
        }
    }
}
