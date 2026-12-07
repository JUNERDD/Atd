mod cdp_listener;
mod cdp_relay;
mod confirmation;
mod extension_mirror;
mod manifest;
mod pipe_server;
mod prompts;
mod session;
mod store;

use super::engines::BrowserPublisherTrust;
use crate::{
    app::module_windows::{Caller, ModuleWindows},
    capabilities::shell_modules::{Context, Extension, RendererCall, ServiceConnectionChange},
};
use ai_win_chrome_host::identity::BrowserIdentity;
use ai_win_core::capabilities::{
    arbiter::DeviceArbiter,
    surfaces::{DocumentToken, RendererSurface},
};
use serde_json::{Value, json};
use std::{cell::RefCell, io, sync::Arc};

use self::prompts::Pending;
pub(super) use session::Channel;
#[cfg(test)]
pub(super) use session::fixture_recovery;

impl BrowserPublisherTrust for Channel {
    fn pin_browser_publisher(&self, browser: &BrowserIdentity) -> io::Result<()> {
        self.trust_selected_browser(browser)
    }

    fn publisher_current(&self, browser: &BrowserIdentity) -> bool {
        self.trusted_browser(browser)
    }
}

pub(super) fn profile(channel: &Channel, addon_available: bool) -> Option<Value> {
    if !channel.ready() || !addon_available {
        return None;
    }
    let actions = channel.chrome_actions();
    let evidence = if actions.is_empty() {
        "Screenshot of the visible page explicitly selected in Atd for Chrome. Attended only."
    } else {
        "Screenshot and one viewport scroll of the visible page explicitly selected in Atd for Chrome. Attended only."
    };
    Some(json!({
        "engine": "chrome",
        "engineVersion": "windows-selected-tab-8",
        "os": "Windows",
        "arch": if cfg!(target_arch = "aarch64") { "arm64" } else { "x86_64" },
        "targetKinds": ["browser"],
        "actions": actions,
        "effects": ["read"],
        "delivery": ["background"],
        "affectsSystemInput": false,
        "qualification": "unqualified",
        "evidence": evidence,
    }))
}

pub(super) fn build(ctx: &Context) -> (Arc<Channel>, Chrome) {
    let channel = Arc::new(Channel::new(ctx));
    let server = pipe_server::Server::start(channel.clone()).ok();
    channel.refresh(server.is_some());
    let extension = Chrome {
        channel: channel.clone(),
        server: RefCell::new(server),
        pending: RefCell::default(),
        shown: RefCell::default(),
        confirmation: RefCell::default(),
        renewal_owner: RefCell::default(),
        wake: ctx.wake.clone(),
        windows: ctx.windows.clone(),
        devices: ctx.devices.clone(),
    };
    (channel, extension)
}

pub(super) struct Chrome {
    channel: Arc<Channel>,
    server: RefCell<Option<pipe_server::Server>>,
    pending: RefCell<Pending>,
    shown: RefCell<Option<(DocumentToken, String)>>,
    confirmation: RefCell<confirmation::Confirmations>,
    renewal_owner: RefCell<Option<DocumentToken>>,
    wake: Arc<dyn Fn() + Send + Sync>,
    windows: ModuleWindows,
    devices: DeviceArbiter,
}

impl Extension for Chrome {
    fn calls(&self) -> &[&'static str] {
        &[
            "computer.chrome.disconnect",
            "computer.chrome.refresh",
            "computer.chrome.revealFolder",
            "computer.chrome.openExtensions",
        ]
    }

    fn call(&self, caller: &Caller, name: &str, args: &Value) -> Result<Value, String> {
        match name {
            "computer.chrome.disconnect" => self.channel.disconnect(
                args["installationId"]
                    .as_str()
                    .ok_or("Missing installation id")?,
            )?,
            "computer.chrome.refresh" => {
                *self.renewal_owner.borrow_mut() = caller.token;
                self.channel.queue_renewal();
                let mut server = self.server.borrow_mut();
                if !server.as_ref().is_some_and(pipe_server::Server::running) {
                    *server = pipe_server::Server::start(self.channel.clone()).ok();
                }
                self.channel.refresh(server.is_some());
            }
            "computer.chrome.revealFolder" => self.channel.reveal_folder()?,
            "computer.chrome.openExtensions" => manifest::open_extensions(|| true)?,
            _ => return Err("Unsupported Chrome call".into()),
        }
        Ok(json!({"ok":true}))
    }

    fn start_call(&self, caller: &Caller, name: &str, args: &Value, reply: RendererCall) {
        if name == "computer.chrome.openExtensions" {
            std::thread::spawn(move || {
                if reply.is_active() {
                    let result = manifest::open_extensions(|| reply.is_active())
                        .map(|()| json!({"ok":true}));
                    reply.complete(result);
                }
            });
        } else {
            reply.complete(self.call(caller, name, args));
        }
    }

    fn service_connection(&self, change: ServiceConnectionChange) {
        self.channel.connection_changed(change);
    }

    fn control(&self, frame: &Value, reply: &ai_win_relay::control_stream::ControlReply) {
        if frame["type"] == "task.activity" && reply.is_connected() {
            self.channel
                .receive_activity(reply.generation(), &frame["snapshot"]);
        }
    }

    fn shown_task(&self, caller: &Caller, task: Option<&str>) {
        *self.shown.borrow_mut() = caller.token.zip(task.map(str::to_owned));
    }

    fn tick(&self) {
        self.channel.expire();
        self.channel.reap_captures();
        self.channel.retry_stops();
        self.channel.poll_asks();
        self.channel.tick_preferences();
        self.confirmation.borrow_mut().drain(self);
        match self.channel.next_prompt() {
            Some(prompt @ (session::Prompt::Pair { .. } | session::Prompt::Renew(_))) => {
                self.confirmation.borrow_mut().start(prompt, self);
            }
            Some(session::Prompt::App) => {
                let _ = self.windows.show(RendererSurface::Panel, true);
            }
            Some(session::Prompt::Settings) => {
                let _ = self.windows.open_settings(Some("computer"));
            }
            Some(session::Prompt::OpenTask(proof)) => {
                if self.channel.validates_open(&proof) {
                    let _ = self.windows.show(RendererSurface::Panel, true);
                    self.pending.borrow_mut().open(proof);
                }
            }
            Some(session::Prompt::Withdraw { proof, unsent }) => {
                self.pending.borrow_mut().withdraw(proof, unsent);
            }
            None => (),
        }
        self.pending.borrow_mut().deliver(
            &self.windows,
            &self.channel,
            self.shown.borrow().as_ref(),
        );
    }

    fn shutdown(&self) {
        self.confirmation.borrow_mut().cancel();
        self.channel.disconnect_all();
        self.channel.reap_captures();
        if let Some(server) = self.server.borrow().as_ref() {
            server.stop();
        }
    }
}
