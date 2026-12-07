#[cfg(windows)]
mod activation;
#[cfg(windows)]
mod identity;
#[cfg_attr(not(windows), allow(dead_code))]
mod invocation;
#[cfg(windows)]
mod model;
#[cfg(windows)]
mod preferences;
#[cfg(windows)]
mod service;
#[cfg(windows)]
mod store;
#[cfg(windows)]
mod toast;

#[cfg(windows)]
use {
    crate::{
        app::module_windows::{Caller, ModuleWindows},
        capabilities::shell_modules::{Context, Extension, ServiceConnectionChange},
    },
    activation::{Delivery, Registration},
    ai_win_core::capabilities::surfaces::{RendererSurface, SurfaceChange, SurfaceEvent},
    ai_win_relay::{Endpoint, RelayState, control_stream::ControlReply},
    identity::Identity,
    invocation::Activated,
    model::{Feed, Target},
    serde_json::Value,
    service::Worker,
    std::{
        cell::{Cell, RefCell},
        collections::VecDeque,
        sync::{
            Arc,
            atomic::{AtomicU64, Ordering},
            mpsc::{Receiver, SyncSender, sync_channel},
        },
        time::{Duration, Instant},
    },
    store::Store,
    toast::Center,
    windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow,
};

#[cfg(windows)]
const PANEL: RendererSurface = RendererSurface::Panel;
#[cfg(windows)]
const ACTIVE_QUEUE: usize = 16;
#[cfg(windows)]
const REFRESH: Duration = Duration::from_secs(30);
#[cfg(windows)]
const RETRY: Duration = Duration::from_secs(2);
#[cfg(windows)]
const COLD_READY: Duration = Duration::from_secs(30);

#[cfg(windows)]
pub(super) fn register(context: &Context) -> Result<Option<Box<dyn Extension>>, String> {
    // A custom profile shares the process AUMID. It must never present or activate the normal
    // user's notifications or change the default installation's Start-menu/COM registration.
    if std::env::var_os("AI_AGENT_DATA_DIR").is_some() {
        return Ok(None);
    }
    let generation = Arc::new(AtomicU64::new(0));
    let Ok(worker) = Worker::start(
        context.relay.clone(),
        context.wake.clone(),
        generation.clone(),
    ) else {
        return Ok(None);
    };
    let (send, activated) = sync_channel(ACTIVE_QUEUE);
    Ok(Some(Box::new(Notifications {
        windows: context.windows.clone(),
        relay: context.relay.clone(),
        wake: context.wake.clone(),
        store: RefCell::default(),
        attempted: Cell::default(),
        runtime: RefCell::default(),
        task: RefCell::default(),
        cleared_for: RefCell::default(),
        endpoint: RefCell::default(),
        connection: Cell::default(),
        feed_due: Cell::new([Instant::now(); 3]),
        in_flight: Cell::default(),
        activated,
        send,
        queued: RefCell::default(),
        openings: RefCell::default(),
        worker,
        generation,
        cold_until: Cell::new(
            std::env::args_os()
                .skip(1)
                .any(|arg| arg == "-Embedding" || arg == "/Embedding")
                .then(|| Instant::now() + COLD_READY),
        ),
    })))
}

#[cfg(windows)]
struct Notifications {
    windows: ModuleWindows,
    relay: Arc<RelayState>,
    wake: Arc<dyn Fn() + Send + Sync>,
    store: RefCell<Option<Store>>,
    attempted: Cell<bool>,
    runtime: RefCell<Option<Runtime>>,
    task: RefCell<Option<String>>,
    cleared_for: RefCell<Option<String>>,
    endpoint: RefCell<Option<Endpoint>>,
    connection: Cell<Option<u64>>,
    feed_due: Cell<[Instant; 3]>,
    in_flight: Cell<[bool; 3]>,
    activated: Receiver<Delivery>,
    send: SyncSender<Delivery>,
    queued: RefCell<VecDeque<(Activated, Instant)>>,
    openings: RefCell<VecDeque<(Target, Instant)>>,
    worker: Worker,
    generation: Arc<AtomicU64>,
    cold_until: Cell<Option<Instant>>,
}

#[cfg(windows)]
struct Runtime {
    _registration: Registration,
    center: Center,
}

#[cfg(windows)]
impl Notifications {
    fn initialize(&self) {
        if self.attempted.get() || self.windows.owner(PANEL).is_err() {
            return;
        }
        self.attempted.set(true);
        let store = crate::lifecycle::data_dir().and_then(|dir| Store::open(&dir));
        if let Ok(store) = store {
            self.store.replace(Some(store));
            let _ = self.start();
        }
    }

    fn start(&self) -> Result<(), String> {
        if self.runtime.borrow().is_none()
            && let Some(identity) = Identity::acquire()
        {
            let registration = Registration::start(
                &identity.class,
                &identity.aumid,
                self.send.clone(),
                self.wake.clone(),
                self.generation.clone(),
            )
            .map_err(|error| error.to_string())?;
            let center = Center::open(&identity.aumid).map_err(|error| error.to_string())?;
            self.runtime.replace(Some(Runtime {
                _registration: registration,
                center,
            }));
            self.feed_due.set([Instant::now(); 3]);
        }
        Ok(())
    }

    fn cancel_activations(&self) {
        self.cold_until.set(None);
        self.generation.fetch_add(1, Ordering::AcqRel);
        self.queued.borrow_mut().clear();
        self.openings.borrow_mut().clear();
    }

    fn watching(&self) -> Option<String> {
        let panel = self.windows.owner(PANEL).ok()?;
        // SAFETY: Only read the foreground handle. No focus or input state is modified.
        (panel.visible && unsafe { GetForegroundWindow() } == panel.hwnd)
            .then(|| self.task.borrow().clone())
            .flatten()
    }

    fn clear_watched(&self) {
        let watching = self.watching();
        if *self.cleared_for.borrow() == watching {
            return;
        }
        let Some(task) = watching.as_ref() else {
            self.cleared_for.take();
            return;
        };
        let runtime = self.runtime.borrow();
        let Some(runtime) = runtime.as_ref() else {
            return;
        };
        let mut store = self.store.borrow_mut();
        if let Some(store) = store.as_mut()
            && let Ok(keys) =
                store.forget(|row| matches!(&row.target, Target::Task(id) if id == task))
        {
            for key in keys {
                let _ = runtime.center.remove(&key);
            }
            self.cleared_for.replace(watching);
        }
    }
}

#[cfg(windows)]
impl Extension for Notifications {
    fn calls(&self) -> &[&'static str] {
        &[
            "notifications.state",
            "notifications.set",
            "notifications.openSystemSettings",
        ]
    }

    fn call(&self, caller: &Caller, name: &str, params: &Value) -> Result<Value, String> {
        self.initialize();
        match name {
            "notifications.state" => Ok(self.state()),
            "notifications.set" if caller.surface == crate::win32::Surface::Settings => {
                self.set(params)
            }
            "notifications.openSystemSettings"
                if caller.surface == crate::win32::Surface::Settings =>
            {
                self.settings()
            }
            _ => Err("Unknown notification action.".into()),
        }
    }

    fn service_connection(&self, change: ServiceConnectionChange) {
        match change {
            ServiceConnectionChange::Connected(generation) => {
                if self
                    .connection
                    .replace(Some(generation))
                    .is_some_and(|old| old != generation)
                {
                    self.cancel_activations();
                }
                self.feed_due.set([Instant::now(); 3]);
                self.in_flight.set([false; 3]);
            }
            ServiceConnectionChange::Disconnected(generation)
                if self.connection.get() == Some(generation) =>
            {
                self.connection.set(None);
                self.cancel_activations();
            }
            ServiceConnectionChange::Disconnected(_) => {}
        }
    }

    fn control(&self, frame: &Value, reply: &ControlReply) {
        if self.connection.get() != Some(reply.generation()) {
            return;
        }
        if frame["type"] == "invalidate"
            && let Some(feed) = frame["scope"].as_str().and_then(Feed::scope)
        {
            self.schedule(feed, Duration::ZERO);
        }
    }

    fn shown_task(&self, _: &Caller, task: Option<&str>) {
        self.task.replace(task.map(str::to_owned));
        self.clear_watched();
    }

    fn surface_event(&self, event: &SurfaceEvent) {
        if event.surface != PANEL {
            return;
        }
        match event.change {
            SurfaceChange::Closed | SurfaceChange::Invalidated(_) => {
                self.task.take();
                self.cancel_activations();
            }
            SurfaceChange::Visibility(true) => self.clear_watched(),
            _ => {}
        }
    }

    fn tick(&self) {
        self.initialize();
        self.update_service();
        self.clear_watched();
        self.poll();
        self.dispatch_activations();
    }

    fn shutdown(&self) {
        self.cancel_activations();
        self.runtime.take();
        self.worker.stop();
    }
}

#[cfg(windows)]
mod delivery;
