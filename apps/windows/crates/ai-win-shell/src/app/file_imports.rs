use super::{
    app_loop::App,
    module_windows::{
        drop_content::{failed, failure, import},
        import_binding::{Binding, DocumentLife},
        overlays::media::{Kind, Media},
    },
};
use crate::win32::{DropContent, DropEvent, Surface};
use ai_win_core::capabilities::surfaces::{DocumentToken, RendererSurface::Panel};
use ai_win_relay::Endpoint;
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    collections::BTreeMap,
    path::PathBuf,
    sync::{Arc, mpsc},
};

enum Job {
    Drop(DropContent),
    Capture(tempfile::TempPath),
}

struct Work {
    job: Job,
    receipt: Option<mpsc::Sender<String>>,
    binding: Arc<Binding>,
}

struct Completed {
    value: Value,
    receipt: Option<mpsc::Sender<String>>,
    binding: Arc<Binding>,
}

type DragKey = (u64, u64);
type Hover = (DragKey, u32, u32);

pub struct FileImports {
    jobs: mpsc::SyncSender<Work>,
    results: mpsc::Receiver<Completed>,
    pending: RefCell<Vec<std::sync::Weak<Binding>>>,
    life: DocumentLife,
    drags: RefCell<BTreeMap<DragKey, Binding>>,
    virtual_preparing: Cell<Option<DragKey>>,
    hover: Cell<Option<Hover>>,
}

impl FileImports {
    pub fn new(
        importer: impl Fn(&Endpoint, &[PathBuf]) -> Result<Value, String> + Send + 'static,
        wake: Arc<dyn Fn() + Send + Sync>,
    ) -> Self {
        let (jobs, queue) = mpsc::sync_channel::<Work>(8);
        let (answer, results) = mpsc::channel();
        std::thread::spawn(move || {
            for Work {
                job,
                binding,
                receipt,
            } in queue
            {
                let value = match job {
                    Job::Drop(content) => import(
                        &|paths| {
                            if !binding.active() {
                                return Err("The drop expired.".into());
                            }
                            importer(&binding.endpoint, paths)
                        },
                        content,
                    ),
                    Job::Capture(file) if binding.active() => {
                        importer(&binding.endpoint, &[file.to_path_buf()])
                            .unwrap_or_else(|_| failure(&[file.to_path_buf()]))
                    }
                    Job::Capture(_) => failure(&[]),
                };
                let result = Completed {
                    value,
                    binding,
                    receipt,
                };
                if answer.send(result).is_err() {
                    break;
                }
                wake();
            }
        });
        Self {
            jobs,
            results,
            pending: RefCell::default(),
            life: DocumentLife::default(),
            drags: RefCell::default(),
            virtual_preparing: Cell::default(),
            hover: Cell::new(None),
        }
    }

    pub(super) fn invalidate(&self, app: &App) {
        self.life.invalidate();
        self.drags.borrow_mut().clear();
        self.virtual_preparing.take();
        self.hover.take();
        self.publish(app);
    }

    pub(super) fn capture_document_life(
        &self,
        app: &App,
        token: DocumentToken,
        endpoint: &Endpoint,
    ) -> Option<Arc<std::sync::atomic::AtomicBool>> {
        self.life
            .bind(app, token, endpoint)
            .map(|binding| binding.live)
    }

    fn drop_binding(&self, app: &App, document: u64) -> Option<Binding> {
        let window = app.windows.get(&Surface::Panel)?;
        if window.document.get() != document || !app.owns_window(&window) {
            return None;
        }
        self.life.bind(
            app,
            app.module_windows.document(Panel)?,
            &app.relay.endpoint()?,
        )
    }

    pub fn event(&self, app: &App, event: DropEvent) {
        match event {
            DropEvent::Over {
                document,
                drag,
                files,
                attachable,
            } => {
                if let Some(binding) = self.drop_binding(app, document) {
                    let mut drags = self.drags.borrow_mut();
                    if drags.len() < 4 {
                        drags.entry((document, drag)).or_insert(binding);
                        self.hover.set(Some(((document, drag), files, attachable)));
                    }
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
                        .is_some_and(|b| b.current(app))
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
                if let Some(binding) = binding.filter(|b| b.current(app))
                    && app
                        .windows
                        .get(&Surface::Panel)
                        .is_some_and(|w| w.document.get() == document)
                {
                    self.offer(app, binding, content);
                }
            }
            DropEvent::Paste { document, content } => {
                if let Some(binding) = self.drop_binding(app, document) {
                    self.offer(app, binding, content);
                }
            }
        }
        self.publish(app);
    }

    fn offer(&self, app: &App, binding: Binding, content: DropContent) {
        if let Err(Work {
            job: Job::Drop(content),
            binding,
            ..
        }) = self.queue(Work {
            job: Job::Drop(content),
            receipt: None,
            binding: Arc::new(binding),
        }) && binding.current(app)
        {
            binding.deliver(app, failed(content));
        }
    }

    /// Own the completed capture until the pinned service has copied it, and deliver the
    /// result only to the document that originally requested it.
    pub(super) fn capture(
        &self,
        app: &App,
        token: DocumentToken,
        endpoint: &Endpoint,
        file: tempfile::TempPath,
        kind: Kind,
        receipt: Option<mpsc::Sender<String>>,
    ) -> Result<(), String> {
        let extension = if kind.image() { "png" } else { "mp4" };
        if file
            .extension()
            .is_none_or(|ext| !ext.eq_ignore_ascii_case(extension))
        {
            return Err("Capture output has an unexpected format.".into());
        }
        let mut binding = self
            .life
            .bind(app, token, endpoint)
            .ok_or("The capture expired.")?;
        binding.preview = Media::link(&file, kind).ok();
        self.queue(Work {
            job: Job::Capture(file),
            receipt,
            binding: Arc::new(binding),
        })
        .map_err(|_| "The resource import queue is unavailable.")?;
        self.publish(app);
        Ok(())
    }

    fn queue(&self, content: Work) -> Result<(), Work> {
        let started = Arc::downgrade(&content.binding);
        self.jobs.try_send(content).map_err(|error| match error {
            mpsc::TrySendError::Full(content) | mpsc::TrySendError::Disconnected(content) => {
                content
            }
        })?;
        self.pending.borrow_mut().push(started);
        Ok(())
    }

    pub fn drain(&self, app: &App) {
        let mut changed = false;
        while let Ok(result) = self.results.try_recv() {
            changed = true;
            if result.binding.current(app) {
                let imported = result.value["resources"][0]["id"]
                    .as_str()
                    .filter(|id| !id.is_empty())
                    .map(str::to_owned);
                let delivered = result.binding.deliver(app, result.value);
                if delivered && let Some(id) = imported {
                    if let Some(receipt) = result.receipt {
                        let _ = receipt.send(id);
                    }
                    if let Some(preview) = result.binding.preview.clone() {
                        preview.show_imported(
                            &app.module_windows.for_surfaces(),
                            result.binding.token,
                            &result.binding.endpoint,
                        );
                    }
                }
            }
        }
        if changed {
            self.publish(app);
        }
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
        jobs.retain(|weak| weak.upgrade().is_some_and(|binding| binding.active()));
        let drags = self.drags.borrow();
        let active = |key| drags.get(&key).is_some_and(Binding::active);
        if let Some((key, files, attachable)) = self.hover.get()
            && active(key)
        {
            json!({ "phase": "over", "files": files, "attachable": attachable })
        } else if !jobs.is_empty() || self.virtual_preparing.get().is_some_and(active) {
            json!({ "phase": "importing", "files": 0, "attachable": 0 })
        } else {
            json!({ "phase": "none", "files": 0, "attachable": 0 })
        }
    }

    fn publish(&self, app: &App) {
        app.send(&Surface::Panel, "files.drag", self.state(), true);
    }
}
