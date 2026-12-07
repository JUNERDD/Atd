pub(crate) mod apps;
pub(crate) mod browser;
mod choice;
mod chrome;
mod coordinator;
mod driver;
mod engines;
mod extension;
mod imaging;
mod monitor;
pub(crate) mod process;
mod sharing;
#[cfg(test)]
mod tests;

use crate::{
    app::module_windows::ModuleWindows,
    capabilities::shell_modules::{ComputerModule, Context, Extension, RendererCall},
};
use ai_win_core::capabilities::surfaces::{DocumentToken, RendererSurface};
use ai_win_driver_kit::computer::{native_capabilities::native_profile, validation::error};
use ai_win_relay::control_inbox::ComputerEvent;
use coordinator::{Config, Work};
use engines::ComputerHandles;
use monitor::{Live, Monitor};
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
    handles: ComputerHandles,
    chrome_ext: Option<chrome::Chrome>,
    browser_ext: Option<browser::Bridge>,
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
    // Construct Chrome before the coordinator worker so pending capture recovery leases are
    // claimed before any device operation is admitted, then wire explicit peer handles.
    let (chrome_channel, chrome_ext) = chrome::build(ctx);
    let (browser_owner, browser_ext) = match browser::build(ctx, chrome_channel.clone()) {
        Some((owner, ext)) => (Some(owner), Some(ext)),
        None => (None, None),
    };
    let handles = ComputerHandles {
        chrome: chrome_channel,
        browser: browser_owner,
    };
    let recover_chrome = handles.chrome.clone();
    register_with(
        ctx,
        dir,
        handles,
        Box::new(move || recover_chrome.reload_capture_recovery()),
        Some(chrome_ext),
        browser_ext,
    )
}

#[cfg(test)]
fn register_at(
    ctx: &Context,
    dir: Option<std::path::PathBuf>,
    recover: Box<dyn Fn() -> Result<(), String> + Send>,
) -> Result<Option<Box<dyn Extension>>, String> {
    let handles = ComputerHandles {
        chrome: Arc::new(chrome::Channel::disconnected_for_test(ctx)),
        browser: None,
    };
    register_with(ctx, dir, handles, recover, None, None)
}

fn register_with(
    ctx: &Context,
    dir: Option<std::path::PathBuf>,
    handles: ComputerHandles,
    recover: Box<dyn Fn() -> Result<(), String> + Send>,
    chrome_ext: Option<chrome::Chrome>,
    browser_ext: Option<browser::Bridge>,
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
        handles: handles.clone(),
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
        handles,
        chrome_ext,
        browser_ext,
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
            .chain(self.handles.browser.as_ref().and_then(|o| o.profile()))
            .chain(chrome::profile(
                &self.handles.chrome,
                self.handles.addon_available(),
            ))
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
                r.complete(Err(error(
                    "busy",
                    "The computer host is unavailable or busy.",
                )));
            } else {
                self.serial.fetch_add(1, Ordering::AcqRel);
            }
        }
    }
}
