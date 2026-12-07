use super::{
    app_loop::App,
    module_windows::{
        capture_delivery::{
            CaptureReservation, CaptureSlot, Delivery, Destination, ImportCapture, Receipt,
        },
        drop_content::{failed, import},
        import_binding::{Binding, DocumentLife, DragBinding},
        overlays::media::Kind,
    },
};
use crate::win32::{DropContent, DropEvent, Surface, windows::DropAdmission};
use ai_win_core::capabilities::surfaces::DocumentToken;
use ai_win_relay::Endpoint;
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    collections::BTreeMap,
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
};

enum Job {
    Drop(Work),
    Capture(ImportCapture),
}
struct Work {
    content: DropContent,
    binding: Arc<Binding>,
}
struct Completed {
    value: Value,
    binding: Arc<Binding>,
}
const MAX_DROPS: usize = 7;

type DragKey = (u64, u64);
type Hover = (DragKey, u32, u32);
pub struct FileImports {
    jobs: mpsc::SyncSender<Job>,
    results: mpsc::Receiver<Completed>,
    pending: RefCell<Vec<std::sync::Weak<Binding>>>,
    life: DocumentLife,
    capture_life: DocumentLife,
    capture_slot: CaptureSlot,
    capture_queued: Arc<AtomicBool>,
    delivery: RefCell<Option<Delivery>>,
    delivering: Cell<bool>,
    drags: RefCell<BTreeMap<DragKey, DragBinding>>,
    virtual_preparing: Cell<Option<DragKey>>,
    hover: Cell<Option<Hover>>,
}

impl FileImports {
    pub fn new(
        importer: impl Fn(&Endpoint, &[PathBuf]) -> Result<Value, String> + Send + 'static,
        wake: Arc<dyn Fn() + Send + Sync>,
    ) -> Self {
        let (jobs, queue) = mpsc::sync_channel::<Job>(MAX_DROPS + 1);
        let capture_queued = Arc::new(AtomicBool::new(false));
        let busy = capture_queued.clone();
        let (answer, results) = mpsc::channel();
        std::thread::spawn(move || {
            for job in queue {
                match job {
                    Job::Capture(capture) => {
                        capture.run(&importer);
                        busy.store(false, Ordering::Release);
                    }
                    Job::Drop(Work { content, binding }) => {
                        let value = import(
                            &|paths| {
                                if !binding.active() {
                                    return Err("The drop expired.".into());
                                }
                                importer(&binding.endpoint, paths)
                            },
                            content,
                        );
                        if answer.send(Completed { value, binding }).is_err() {
                            break;
                        }
                    }
                }
                wake();
            }
        });
        Self {
            jobs,
            results,
            pending: RefCell::default(),
            life: DocumentLife::default(),
            capture_life: DocumentLife::default(),
            capture_slot: CaptureSlot::default(),
            capture_queued,
            delivery: RefCell::default(),
            delivering: Cell::default(),
            drags: RefCell::default(),
            virtual_preparing: Cell::default(),
            hover: Cell::new(None),
        }
    }

    pub(super) fn invalidate(&self, app: &App) {
        self.life.invalidate();
        self.invalidate_capture();
        self.drags.borrow_mut().clear();
        self.virtual_preparing.take();
        self.hover.take();
        self.publish(app);
    }

    pub(super) fn invalidate_capture(&self) {
        self.capture_life.invalidate();
        self.delivery.take();
    }

    pub(super) fn capture_document_life(
        &self,
        app: &App,
        token: DocumentToken,
        endpoint: &Endpoint,
    ) -> Option<std::rc::Rc<CaptureReservation>> {
        if self.delivering.get() || self.delivery.borrow().is_some() {
            return None;
        }
        self.capture_life
            .bind(app, token, endpoint)
            .and_then(|binding| self.capture_slot.reserve(binding.live))
    }

    pub(super) fn admit_drop(&self, app: &App, admission: DropAdmission) -> bool {
        let (document, drag, offer) = match admission {
            DropAdmission::Offer { document, drag } => (document, drag, true),
            DropAdmission::Continue { document, drag } => (document, drag, false),
        };
        let key = (document, drag);
        if !offer {
            return self
                .drags
                .borrow()
                .get(&key)
                .is_some_and(|drop| drop.current(app, document));
        }
        let Some(binding) = DragBinding::offer(&self.life, app, document) else {
            return false;
        };

        let mut drags = self.drags.borrow_mut();
        let mut pending = self.pending.borrow_mut();
        pending.retain(|work| work.strong_count() != 0);
        if drags.len() + pending.len() >= MAX_DROPS || drags.contains_key(&key) {
            return false;
        }
        drags.insert(key, binding);
        true
    }

    pub fn event(&self, app: &App, event: DropEvent) {
        match event {
            DropEvent::Over {
                document,
                drag,
                files,
                attachable,
            } => {
                if self.admit_drop(app, DropAdmission::Continue { document, drag }) {
                    self.hover.set(Some(((document, drag), files, attachable)));
                }
            }
            DropEvent::Leave { document, drag } => {
                self.drags.borrow_mut().remove(&(document, drag));
                self.end_hover((document, drag));
            }
            DropEvent::VirtualPreparing {
                document,
                drag,
                active,
            } => {
                self.end_hover((document, drag));
                if active {
                    if self
                        .drags
                        .borrow()
                        .get(&(document, drag))
                        .is_some_and(|b| b.current(app, document))
                    {
                        self.virtual_preparing.set(Some((document, drag)));
                    }
                } else {
                    self.drags.borrow_mut().remove(&(document, drag));
                    if self.virtual_preparing.get() == Some((document, drag)) {
                        self.virtual_preparing.take();
                    }
                }
            }
            DropEvent::Drop {
                document,
                drag,
                content,
            } => {
                self.end_hover((document, drag));
                let binding = self.drags.borrow_mut().remove(&(document, drag));
                if let Some(binding) = binding.filter(|b| b.current(app, document))
                    && app
                        .windows
                        .get(&Surface::Panel)
                        .is_some_and(|w| w.document.get() == document)
                {
                    self.offer(app, binding.binding, content);
                }
            }
        }
        self.publish(app);
    }

    fn offer(&self, app: &App, binding: Binding, content: DropContent) {
        let binding = Arc::new(binding);
        let pending = Arc::downgrade(&binding);
        match self.jobs.try_send(Job::Drop(Work { content, binding })) {
            Ok(()) => self.pending.borrow_mut().push(pending),
            Err(mpsc::TrySendError::Full(job) | mpsc::TrySendError::Disconnected(job)) => {
                if let Job::Drop(work) = job
                    && work.binding.current(app)
                {
                    work.binding.deliver(app, failed(work.content));
                }
            }
        }
    }

    pub(super) fn capture(
        &self,
        app: &App,
        token: DocumentToken,
        endpoint: &Endpoint,
        file: tempfile::TempPath,
        kind: Kind,
        destination: Destination,
    ) -> Result<Option<Receipt>, String> {
        if self.delivery.borrow().is_some()
            || self.delivering.get()
            || (matches!(&destination, Destination::SaveFromResult { .. })
                && self.capture_slot.busy())
        {
            return Err("Finish saving the current capture first.".into());
        }
        let binding = self
            .capture_life
            .bind(app, token, endpoint)
            .ok_or("The capture expired.")?;
        if let Destination::SaveFromResult { origin, .. } = &destination
            && (!origin.load(Ordering::Acquire) || !Arc::ptr_eq(origin, &binding.live))
        {
            return Err("The capture preview expired.".into());
        }
        let (delivery, receipt) = Delivery::new(binding, file, kind, destination)?;
        self.delivery.replace(Some(delivery));
        Ok(receipt)
    }

    pub fn drain(&self, app: &App) {
        let mut changed = false;
        while let Ok(result) = self.results.try_recv() {
            changed = true;
            result.binding.deliver(app, result.value);
        }
        if changed {
            self.publish(app);
        }
        if let Some(mut delivery) = self.delivery.take() {
            self.delivering.set(true);
            if delivery.tick(app, |work| self.submit_capture(work)) {
                self.delivery.replace(Some(delivery));
            }
            self.delivering.set(false);
        }
    }

    fn submit_capture(&self, work: ImportCapture) -> bool {
        // Capture holds its own queue slot until the worker returns, even after navigation.
        if self.capture_queued.swap(true, Ordering::AcqRel) {
            return false;
        }
        if self.jobs.try_send(Job::Capture(work)).is_ok() {
            return true;
        }
        self.capture_queued.store(false, Ordering::Release);
        false
    }

    fn end_hover(&self, key: (u64, u64)) {
        if self
            .hover
            .get()
            .is_some_and(|(current, _, _)| current == key)
        {
            self.hover.take();
        }
    }

    pub fn state(&self) -> Value {
        let mut jobs = self.pending.borrow_mut();
        jobs.retain(|work| work.strong_count() != 0);
        let drags = self.drags.borrow();
        let active = |key| drags.get(&key).is_some_and(DragBinding::active);
        let importing = jobs
            .iter()
            .any(|work| work.upgrade().is_some_and(|binding| binding.active()));
        if let Some((key, files, attachable)) = self.hover.get()
            && active(key)
        {
            json!({ "phase": "over", "files": files, "attachable": attachable })
        } else if importing || self.virtual_preparing.get().is_some_and(active) {
            json!({ "phase": "importing", "files": 0, "attachable": 0 })
        } else {
            json!({ "phase": "none", "files": 0, "attachable": 0 })
        }
    }

    fn publish(&self, app: &App) {
        app.send(&Surface::Panel, "files.drag", self.state(), true);
    }
}
