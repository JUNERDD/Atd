mod cdp_listener;
mod cdp_relay;
mod confirmation;
mod extension_mirror;
mod manifest;
mod native_host;
mod pipe_server;
mod prompts;
mod session;
mod store;

#[cfg(debug_assertions)]
pub(super) use native_host::dev_receipt::hashes as dev_program_hashes;
pub(crate) use native_host::identity::{BrowserIdentity, HeldProcess, verified_browser};

use crate::app::module_windows::ModuleWindows;
use crate::{
    app::module_windows::Caller,
    capabilities::shell_modules::{Context, Extension, RendererCall, ServiceConnectionChange},
};
use ai_win_core::capabilities::{
    arbiter::DeviceArbiter,
    surfaces::{DocumentToken, RendererSurface},
};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    fs::File,
    io,
    path::{Path, PathBuf},
    sync::{Arc, OnceLock},
};

use self::{
    native_host::{hello, identity},
    prompts::Pending,
};

pub(crate) fn pinned_sibling(name: &str) -> Result<(PathBuf, File), String> {
    if !matches!(name, hello::EXE | "atd-computer-driver.exe") {
        return Err("Unknown Atd computer executable".into());
    }
    let shell = std::env::current_exe().map_err(|e| e.to_string())?;
    if !shell
        .file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case(hello::SHELL_EXE))
    {
        return Err("The Windows shell layout is unavailable".into());
    }
    let path = shell.with_file_name(name);
    let file = identity::hold_image(&path)
        .and_then(|file| {
            identity::verify_atd_file(&file, &path)?;
            Ok(file)
        })
        .map_err(|e| e.to_string())?;
    Ok((path, file))
}

pub(crate) fn local_process(pid: u32) -> io::Result<HeldProcess> {
    HeldProcess::open(pid, &identity::current_sid()?)
}

pub(crate) fn verify_launched(pid: u32, path: &Path) -> Result<(), String> {
    let peer = local_process(pid).map_err(|e| e.to_string())?;
    identity::verify_atd(&peer, path).map_err(|e| e.to_string())
}

static CHANNEL: OnceLock<std::sync::Mutex<std::sync::Weak<session::Channel>>> = OnceLock::new();

fn channel() -> Option<Arc<session::Channel>> {
    CHANNEL.get()?.lock().ok()?.upgrade()
}

pub(super) fn preview_current(env: &Value, reference: &Value) -> bool {
    channel().is_some_and(|channel| channel.preview_current(env, reference))
}

pub(super) fn preview_guard(
    env: &Value,
    reference: &Value,
) -> Option<Arc<dyn Fn() -> bool + Send + Sync>> {
    channel()?.preview_guard(env, reference)
}

#[cfg(test)]
pub(super) use session::fixture_recovery;

pub(super) fn reload_capture_recovery() -> Result<(), String> {
    channel()
        .ok_or("The capture recovery channel is unavailable")?
        .reload_capture_recovery()
}

pub fn state() -> Value {
    channel().map_or_else(session::unavailable, |channel| channel.state())
}

pub fn profile() -> Option<Value> {
    let channel = channel()?;
    if !channel.ready() || !super::browser::selected_worker::available() {
        return None;
    }
    let actions = channel.chrome_actions();
    let evidence = if actions.is_empty() {
        "Screenshot of the visible page explicitly selected in Atd for Chrome. Attended only."
    } else {
        "Screenshot and one viewport scroll of the visible page explicitly selected in Atd for Chrome. Attended only."
    };
    Some(
        json!({"engine":"chrome","engineVersion":"windows-selected-tab-8","os":"Windows",
        "arch":if cfg!(target_arch = "aarch64") {"arm64"} else {"x86_64"},"targetKinds":["browser"],
        "actions":actions,"effects":["read"],"delivery":["background"],"affectsSystemInput":false,
        "qualification":"unqualified","evidence":evidence}),
    )
}

pub fn request(
    op: &Value,
    envelope: &Value,
    host_generation: u64,
    stopped: &dyn Fn() -> bool,
) -> Option<Result<Value, Value>> {
    let channel = channel();
    if !session::targets::handles(op)
        && !channel
            .as_ref()
            .is_some_and(|channel| channel.owns_action(op, envelope))
    {
        return None;
    }
    Some(channel.map_or_else(
        || Err(session::targets::unavailable()),
        |channel| channel.request(op, envelope, host_generation, stopped),
    ))
}

pub(super) fn context_observation(
    op: &Value,
    env: &Value,
    stopped: &dyn Fn() -> bool,
    scope: &super::read_capture::ReadScope,
) -> Result<(Value, super::read_capture::Current), Value> {
    channel()
        .ok_or_else(session::targets::unavailable)?
        .context_observation(op, env, stopped, scope)
}

pub fn cancel(run_id: &str, operation: Option<&str>) {
    if let Some(channel) = channel() {
        channel.cancel(run_id, operation);
    }
}

pub fn disconnect() {
    if let Some(channel) = channel() {
        channel.disconnect_all();
    }
}

pub(crate) fn pin_browser_publisher(browser: &BrowserIdentity) -> io::Result<()> {
    channel()
        .ok_or_else(identity::denied)?
        .trust_selected_browser(browser)
}

pub(crate) fn publisher_current(browser: &BrowserIdentity) -> bool {
    channel().is_some_and(|channel| channel.trusted_browser(browser))
}

pub fn register(ctx: &Context) -> Result<Option<Box<dyn Extension>>, String> {
    let channel = Arc::new(session::Channel::new(ctx));
    let server = pipe_server::Server::start(channel.clone()).ok();
    channel.refresh(server.is_some());
    *CHANNEL.get_or_init(Default::default).lock().unwrap() = Arc::downgrade(&channel);
    Ok(Some(Box::new(Chrome {
        channel,
        server: RefCell::new(server),
        pending: RefCell::default(),
        shown: RefCell::default(),
        confirmation: RefCell::default(),
        renewal_owner: RefCell::default(),
        wake: ctx.wake.clone(),
        windows: ctx.windows.clone(),
        devices: ctx.devices.clone(),
    })))
}

struct Chrome {
    channel: Arc<session::Channel>,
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
