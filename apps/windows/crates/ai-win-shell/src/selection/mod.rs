mod ancestry;
#[cfg(windows)]
mod clipboard_copy;
#[cfg(windows)]
mod clipboard_data;
#[cfg_attr(not(windows), allow(dead_code))]
mod clipboard_version;
#[cfg(windows)]
mod copy_input;
#[cfg_attr(not(windows), allow(dead_code))]
mod failure;
#[cfg(windows)]
mod foreground_identity;
#[cfg(windows)]
mod monitor;
#[cfg(windows)]
mod native_consent;
#[cfg(windows)]
mod permission;
#[cfg(windows)]
mod provider;
#[cfg(windows)]
mod service;
mod target;
#[cfg(windows)]
mod toolbar;
#[cfg(windows)]
mod toolbar_probe;
#[cfg(windows)]
mod toolbar_settings;
#[cfg(windows)]
mod uia_engine;
#[cfg(windows)]
mod uia_read_text;
#[cfg(windows)]
mod uia_reader;
#[cfg(windows)]
mod worker;
#[cfg(all(test, not(windows)))]
#[allow(dead_code)]
mod worker {
    pub(super) type Gate = std::sync::Arc<dyn Fn() -> bool + Send + Sync>;
    pub(super) const TIMEOUT: std::time::Duration = std::time::Duration::from_millis(750);
}
#[cfg(windows)]
mod wps_adapter;
#[cfg_attr(not(windows), allow(dead_code))]
mod wps_sample;
#[cfg(windows)]
mod write_overlay;
#[cfg(windows)]
mod write_reply;
mod write_target;
mod writeback;

use failure::Failure;
#[cfg(windows)]
use {
    crate::{
        app::module_windows::{Caller, ModuleWindows},
        capabilities::shell_modules::{Context, Extension},
    },
    ai_win_core::capabilities::{
        arbiter::DeviceArbiter,
        surfaces::{DocumentToken, RendererSurface::Panel},
    },
    serde_json::{Value, json},
    std::{
        cell::RefCell,
        rc::{Rc, Weak},
        sync::{
            Arc,
            atomic::AtomicBool,
            mpsc::{Receiver, SyncSender, sync_channel},
        },
        time::{Duration, Instant},
    },
    target::Target,
    worker::{Action, Answer, Gate, Pending, Worker},
    write_target::Offer,
    writeback::PendingWrite,
};
#[cfg(windows)]
pub(super) use {
    foreground_identity::{ForegroundIdentity, capture_foreground},
    write_overlay::{write_availability, write_from_overlay},
};

#[cfg(windows)]
const NATIVE_TEXT_LIMIT: usize = 100_000;
#[cfg(windows)]
const SERVICE_TEXT_LIMIT: usize = 1_000_000;
#[cfg(windows)]
const CONSENT_AGE: Duration = Duration::from_secs(120);

#[cfg(windows)]
thread_local! {
    static PROVIDER: RefCell<Weak<State>> = const { RefCell::new(Weak::new()) };
}

#[cfg(windows)]
pub(super) fn register(context: &Context) -> Result<Option<Box<dyn Extension>>, String> {
    let Some(worker) = Worker::start(
        context.wake.clone(),
        context.relay.clone(),
        context.devices.clone(),
    ) else {
        return Ok(None);
    };
    let state = Rc::new(State {
        worker,
        permission: permission::Permission::default(),
        service: RefCell::default(),
        toolbar: toolbar::Toolbar::new(context.windows.clone(), context.wake.clone()),
        windows: context.windows.clone(),
        devices: context.devices.clone(),
        awaiting: RefCell::new(None),
        stash: RefCell::new(None),
        offer: RefCell::new(None),
        writing: RefCell::new(None),
        write_lifecycle: Arc::new(AtomicBool::new(true)),
    });
    PROVIDER.with(|current| current.replace(Rc::downgrade(&state)));
    Ok(Some(Box::new(Selection(state))))
}

#[cfg(windows)]
pub(super) fn prepare_summon(
    panel: DocumentToken,
    hwnd: usize,
    selection_wanted: bool,
    still_current: impl Fn() -> bool + Send + Sync + 'static,
) -> Option<Receiver<()>> {
    PROVIDER
        .with(|provider| provider.borrow().upgrade())?
        .prepare(panel, hwnd, selection_wanted, Arc::new(still_current))
}

#[cfg(windows)]
pub(super) fn clear_summon(panel: DocumentToken) {
    if let Some(provider) = PROVIDER.with(|provider| provider.borrow().upgrade()) {
        provider.clear(panel);
    }
}

#[cfg(windows)]
pub(super) fn write_target(panel: DocumentToken) -> Option<Value> {
    let provider = PROVIDER.with(|provider| provider.borrow().upgrade())?;
    if provider.windows.document(Panel) != Some(panel) || !target::desktop_ready() {
        return None;
    }
    let offers = provider.offer.borrow();
    offers
        .as_ref()
        .filter(|(document, offer)| *document == panel && offer.active())
        .map(|(_, offer)| offer.bridge())
        .or_else(|| {
            let stash = provider.stash.borrow();
            let id = stash
                .as_ref()
                .filter(|saved| saved.panel == panel && saved.expires > Instant::now())?
                .cell_id
                .as_deref()?;
            Some(json!({"id":id,"app":"WPS Spreadsheets","writable":false,"selectionKind":"cells"}))
        })
}

#[cfg(windows)]
struct Selection(Rc<State>);

#[cfg(windows)]
struct State {
    worker: Worker,
    toolbar: toolbar::Toolbar,
    permission: permission::Permission,
    service: RefCell<Option<service::Read>>,
    windows: ModuleWindows,
    devices: DeviceArbiter,
    awaiting: RefCell<Option<Summon>>,
    stash: RefCell<Option<Stash>>,
    offer: RefCell<Option<(DocumentToken, Offer)>>,
    writing: RefCell<Option<PendingWrite>>,
    write_lifecycle: Arc<AtomicBool>,
}

#[cfg(windows)]
struct Summon {
    panel: DocumentToken,
    pending: Pending,
    done: SyncSender<()>,
}

#[cfg(windows)]
struct Stash {
    panel: DocumentToken,
    expires: Instant,
    result: Result<(String, String), Failure>,
    cell_id: Option<String>,
}

#[cfg(windows)]
impl State {
    fn clear(&self, panel: DocumentToken) {
        if self
            .offer
            .borrow()
            .as_ref()
            .is_some_and(|(document, _)| *document == panel)
        {
            self.offer.borrow_mut().take();
        }
        self.abandon_write(Some(panel));
        if self
            .awaiting
            .borrow()
            .as_ref()
            .is_some_and(|request| request.panel == panel)
        {
            self.awaiting.borrow_mut().take();
        }
        if self
            .stash
            .borrow()
            .as_ref()
            .is_some_and(|capture| capture.panel == panel)
        {
            self.stash.borrow_mut().take();
        }
    }

    fn prepare(
        &self,
        panel: DocumentToken,
        hwnd: usize,
        selection_wanted: bool,
        gate: Gate,
    ) -> Option<Receiver<()>> {
        self.offer.borrow_mut().take();
        self.awaiting.borrow_mut().take();
        self.stash.borrow_mut().take();
        if self.windows.document(Panel) != Some(panel) || !gate() {
            return None;
        }
        let pending = Target::capture(hwnd).and_then(|target| {
            self.worker
                .submit(target, Action::Summon { selection_wanted }, gate)
        });
        match pending {
            Ok(pending) => {
                let (done, completion) = sync_channel(1);
                self.awaiting.replace(Some(Summon {
                    panel,
                    pending,
                    done,
                }));
                Some(completion)
            }
            Err(error) => {
                self.store(panel, Err(error));
                None
            }
        }
    }

    fn store(&self, panel: DocumentToken, result: Result<Answer, Failure>) {
        let (capture, offer, cell_id) = match result {
            Ok(Answer::Summoned { capture, write }) => (capture, write, None),
            Ok(Answer::Cells(id)) => (Err(Failure::NoSelection), None, Some(id)),
            Err(error) => (Err(error), None, None),
            _ => (Err(Failure::Unavailable), None, None),
        };
        self.offer.replace(offer.map(|offer| (panel, offer)));
        let text = capture.and_then(|text| {
            time::OffsetDateTime::now_utc()
                .format(&time::format_description::well_known::Rfc3339)
                .map(|captured| (text, captured))
                .map_err(|_| Failure::Unavailable)
        });
        self.stash.replace(Some(Stash {
            panel,
            expires: Instant::now() + CONSENT_AGE,
            result: text,
            cell_id,
        }));
    }

    fn capture(&self, caller: &Caller) -> Value {
        let stash = self.stash.borrow();
        let result = stash
            .as_ref()
            .filter(|saved| {
                caller.token == Some(saved.panel)
                    && self.windows.document(Panel) == Some(saved.panel)
                    && saved.expires > Instant::now()
                    && target::desktop_ready()
            })
            .map(|saved| saved.result.as_ref());
        match result {
            Some(Ok((text, captured))) => json!({"ok":true,"text":text,"capturedAt":captured}),
            Some(Err(error)) => json!({"ok":false,"reason":error.capture_reason()}),
            None => json!({"ok":false,"reason":"noSelection"}),
        }
    }

    fn tick(&self) {
        let current = self
            .awaiting
            .borrow()
            .as_ref()
            .and_then(|request| request.pending.poll());
        if let Some(result) = current
            && let Some(request) = self.awaiting.borrow_mut().take()
        {
            if self.windows.document(Panel) == Some(request.panel) {
                self.store(request.panel, result);
            }
            let _ = request.done.send(());
        }
        if self
            .stash
            .borrow()
            .as_ref()
            .is_some_and(|saved| saved.expires <= Instant::now())
        {
            self.stash.borrow_mut().take();
        }
    }
}
