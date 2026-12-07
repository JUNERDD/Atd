pub(super) mod apps;
pub(super) mod browser;
mod choice;
pub(super) mod chrome;
mod coordinator;
mod driver;
mod imaging;
mod monitor;
mod native_capabilities;
mod read_capture;
mod sharing;
#[cfg(test)]
mod tests;
mod utils;

use crate::{
    app::module_windows::{Caller, ModuleWindows},
    capabilities::shell_modules::{ComputerModule, Context, Extension, RendererCall},
    win32::Surface,
};
use ai_win_core::capabilities::surfaces::{
    DocumentToken, RendererSurface, SurfaceChange, SurfaceEvent,
};
use ai_win_relay::control_inbox::ComputerEvent;
use coordinator::{Config, Work};
use monitor::{Live, Monitor};
use native_capabilities::native_profile;
use serde_json::{Value, json};
use sharing::picker::{Picker, Selection};
use std::{
    cell::{Cell, RefCell},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc,
    },
    thread::{self, JoinHandle},
};

struct Computer {
    windows: ModuleWindows,
    live: Live,
    monitor: Monitor,
    serial: Arc<AtomicU64>,
    closed: Arc<AtomicBool>,
    work: mpsc::SyncSender<Work>,
    thread: RefCell<Option<JoinHandle<()>>>,
    picks: RefCell<Option<mpsc::Receiver<Selection>>>,
    picker: RefCell<Option<Picker>>,
    shown: RefCell<Option<(DocumentToken, String)>>,
    connected: Cell<bool>,
    last: RefCell<Value>,
}
pub(crate) fn register(ctx: &Context) -> Result<Option<Box<dyn Extension>>, String> {
    let dir = std::env::var_os("AI_COMPUTER_HOST_DIR")
        .map(std::path::PathBuf::from)
        .or_else(|| {
            std::env::var_os("LOCALAPPDATA")
                .map(|p| std::path::PathBuf::from(p).join("Atd Computer Host"))
        });
    register_at(ctx, dir, Box::new(chrome::reload_capture_recovery))
}
fn register_at(
    ctx: &Context,
    dir: Option<std::path::PathBuf>,
    recover: Box<dyn Fn() -> Result<(), String> + Send>,
) -> Result<Option<Box<dyn Extension>>, String> {
    let live = Live::default();
    let serial = Arc::new(AtomicU64::new(1));
    let closed = Arc::new(AtomicBool::new(false));
    let (work, rx) = mpsc::sync_channel(32);
    let (picker, picks) = mpsc::sync_channel(1);
    let config = Config {
        dir,
        recover,
        board: live.clone(),
        devices: ctx.devices.clone(),
        serial: serial.clone(),
        closed: closed.clone(),
        wake: ctx.wake.clone(),
        picker,
    };
    let thread = thread::Builder::new()
        .name("computer-host".into())
        .spawn(move || config.work(rx))
        .ok();
    let monitor = Monitor::new(live.clone(), serial.clone());
    Ok(Some(Box::new(Computer {
        windows: ctx.windows.clone(),
        live,
        monitor,
        serial,
        closed,
        work,
        thread: RefCell::new(thread),
        picks: RefCell::new(Some(picks)),
        picker: RefCell::default(),
        shown: RefCell::default(),
        connected: Cell::new(false),
        last: RefCell::default(),
    })))
}
impl ComputerModule for Computer {
    fn hello(&self) -> Option<Value> {
        let b = self.live.lock().ok()?;
        if b.generation == 0 {
            return None;
        }
        let profiles: Vec<_> = b
            .native_ready
            .then(native_profile)
            .into_iter()
            .chain(browser::profile())
            .chain(chrome::profile())
            .collect();
        Some(
            json!({"type":"computer.hello","host":{"hostId":b.host,"hostGeneration":b.generation,"protocol":12,"lockHeld":true,"profiles":profiles,"unsettled":b.open_actions.iter().take(100).collect::<Vec<_>>()}}),
        )
    }
    fn receive(&self, event: ComputerEvent) {
        match &event {
            ComputerEvent::Connected { .. } => self.connected.set(true),
            ComputerEvent::Disconnected { .. } => {
                self.connected.set(false);
                if let Ok(mut b) = self.live.lock() {
                    b.suspend(monitor::PreviewStatus::Disconnected);
                }
                self.serial.fetch_add(1, Ordering::AcqRel);
            }
            ComputerEvent::Cancelled { cancel, .. } if cancel.operation_id.is_none() => {
                if let Ok(mut b) = self.live.lock()
                    && b.sources.iter().any(|s| s["runId"] == cancel.run_id)
                {
                    self.serial.fetch_add(1, Ordering::AcqRel);
                    b.dismiss();
                }
            }
            _ => {}
        }
        let owner = self
            .windows
            .owner(RendererSurface::Panel)
            .ok()
            .filter(|w| w.visible)
            .map_or(0, |w| w.hwnd.0 as usize);
        if let Err(err) = self.work.try_send(Work::Event(
            event,
            owner,
            self.serial.load(Ordering::Acquire),
        )) {
            let work = match err {
                mpsc::TrySendError::Disconnected(w) | mpsc::TrySendError::Full(w) => w,
            };
            if let Work::Event(ComputerEvent::Request(r), _, _) = work {
                r.complete(Err(utils::error(
                    "busy",
                    "The computer host is unavailable or busy.",
                )));
            } else {
                self.serial.fetch_add(1, Ordering::AcqRel);
            }
        }
    }
}
impl Extension for Computer {
    fn computer(&self) -> Option<&dyn ComputerModule> {
        Some(self)
    }
    fn calls(&self) -> &[&'static str] {
        &[
            "computer.preview.show",
            "computer.acknowledgeUnsettled",
            "computer.setPointerVisible",
        ]
    }
    fn call(&self, caller: &Caller, name: &str, args: &Value) -> Result<Value, String> {
        match name {
            "computer.setPointerVisible" => {
                self.live.lock().map_err(|_| "Monitor unavailable")?.pointer = args["visible"]
                    .as_bool()
                    .ok_or("Invalid pointer visibility")?;
                Ok(json!({}))
            }
            "computer.preview.show" => {
                let task = args["taskId"].as_str().unwrap_or("");
                let eligible = matches!(caller.surface, Surface::Panel)
                    && self.windows.admits(caller)
                    && self.shown.borrow().as_ref().is_some_and(|(token, shown)| {
                        Some(*token) == caller.token && shown == task
                    })
                    && self
                        .windows
                        .owner(RendererSurface::Panel)
                        .is_ok_and(|w| w.visible && w.hwnd == caller.owner);
                Ok(json!({"shown":eligible && self.monitor.show(task,true)}))
            }
            _ => Err("Unknown computer call".into()),
        }
    }
    fn start_call(&self, caller: &Caller, name: &str, args: &Value, reply: RendererCall) {
        if name != "computer.acknowledgeUnsettled" {
            reply.complete(self.call(caller, name, args));
            return;
        }
        if !matches!(caller.surface, Surface::Settings) || !self.windows.admits(caller) {
            reply.complete(Err(
                "Open Computer settings to acknowledge an unsettled action.".into(),
            ));
            return;
        }
        if let Err(err) = self
            .work
            .try_send(Work::Acknowledge(args["actionIds"].clone(), reply))
        {
            let work = match err {
                mpsc::TrySendError::Full(w) | mpsc::TrySendError::Disconnected(w) => w,
            };
            if let Work::Acknowledge(_, reply) = work {
                reply.complete(Err("The computer host is busy or unavailable.".into()));
            }
        }
    }
    fn shown_task(&self, caller: &Caller, task: Option<&str>) {
        if matches!(caller.surface, Surface::Panel) {
            self.shown
                .replace(caller.token.zip(task.map(str::to_owned)));
        }
    }
    fn surface_event(&self, event: &SurfaceEvent) {
        if event.surface == RendererSurface::Panel
            && matches!(
                event.change,
                SurfaceChange::Closed | SurfaceChange::Invalidated(_)
            )
        {
            self.shown.take();
            self.serial.fetch_add(1, Ordering::AcqRel);
        }
    }
    fn tick(&self) {
        if let Some(rx) = self.picks.borrow().as_ref()
            && let Ok(selection) = rx.try_recv()
            && self.picker.borrow().is_none()
            && let Ok(w) = self.windows.owner(RendererSurface::Panel)
            && w.visible
        {
            self.picker.replace(Picker::start(w.hwnd, selection));
        }
        if self.picker.borrow().as_ref().is_some_and(Picker::tick) {
            self.picker.take();
        }
        self.monitor.update();
        let chrome = chrome::state();
        let managed = browser::profile().is_some();
        let state = {
            let Ok(b) = self.live.lock() else { return };
            json!({"host":if b.locked{"locked"}else if b.generation>0 && self.connected.get(){"ready"}else{"unavailable"},
                "pointerVisible":b.pointer,"typing":false,"typingAnimation":false,"previews":b.sources,
                "engines":[{"engine":"atd","state":if b.native_ready{"unqualified"}else{"unavailable"},"detail":if b.native_ready{"Attended windows only."}else{"The verified computer driver or Windows accessibility is unavailable."}},
                    {"engine":"playwright","state":if managed{"unqualified"}else{"unavailable"},"detail":if managed{"Attended managed browser."}else{"The browser worker or its managed browser is unavailable."}}],
                "unsettled":{"count":b.open_actions.len(),"actionIds":b.open_actions.iter().take(50).collect::<Vec<_>>()},"captureConsent":null,
                "postEventAccess":b.native_ready && sharing::desktop::interactive(),"chrome":chrome})
        };
        if *self.last.borrow() == state {
            return;
        }
        let panel =
            self.windows
                .publish_state(RendererSurface::Panel, "computer.state", state.clone());
        let settings =
            self.windows
                .publish_state(RendererSurface::Settings, "computer.state", state.clone());
        if panel.is_ok() && settings.is_ok() {
            self.last.replace(state);
        }
    }
    fn shutdown(&self) {
        self.closed.store(true, Ordering::Release);
        self.picker.take();
        self.picks.take();
        if let Some(thread) = self.thread.take() {
            // The worker may be dismissing a modal selector owned by the STA. Service synchronous
            // window messages so its owner can be re-enabled before the worker returns.
            use windows::Win32::UI::WindowsAndMessaging::*;
            while !thread.is_finished() {
                // SAFETY: dispatch sent messages on this STA. Posted shell work stays in its queue.
                unsafe {
                    MsgWaitForMultipleObjectsEx(None, 20, QS_SENDMESSAGE, MWMO_INPUTAVAILABLE);
                    let _ = PeekMessageW(&mut MSG::default(), None, WM_NULL, WM_NULL, PM_NOREMOVE);
                }
            }
            let _ = thread.join();
        }
    }
}
