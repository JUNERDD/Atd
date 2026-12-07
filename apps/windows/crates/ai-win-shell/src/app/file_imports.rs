use super::{
    app_loop::App,
    module_windows::import_binding::{Binding, DocumentLife},
};
use crate::win32::{DropContent, DropEvent, ImageFormat, Surface, drop_image};
use ai_win_core::capabilities::surfaces::RendererSurface::Panel;
use ai_win_relay::Endpoint;
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{Arc, mpsc},
};

struct Work {
    content: DropContent,
    binding: Box<Binding>,
}

struct Completed {
    value: Value,
    binding: Box<Binding>,
}

pub struct FileImports {
    jobs: mpsc::SyncSender<Work>,
    results: mpsc::Receiver<Completed>,
    busy: Cell<usize>,
    life: DocumentLife,
    drags: RefCell<BTreeMap<(u64, u64), Binding>>,
    virtual_preparing: Cell<Option<(u64, u64)>>,
    hover: Cell<Option<(u32, u32)>>,
}

impl FileImports {
    pub fn new(
        importer: impl Fn(&Endpoint, &[PathBuf]) -> Result<Value, String> + Send + 'static,
        wake: Arc<dyn Fn() + Send + Sync>,
    ) -> Self {
        let (jobs, queue) = mpsc::sync_channel::<Work>(8);
        let (answer, results) = mpsc::channel();
        std::thread::spawn(move || {
            for Work { content, binding } in queue {
                let value = import(
                    &|paths| {
                        if !binding.active() {
                            return Err("The drop expired.".into());
                        }
                        importer(&binding.endpoint, paths)
                    },
                    content,
                );
                let result = Completed { value, binding };
                if answer.send(result).is_err() {
                    break;
                }
                wake();
            }
        });
        Self {
            jobs,
            results,
            busy: Cell::new(0),
            life: DocumentLife::default(),
            drags: RefCell::default(),
            virtual_preparing: Cell::default(),
            hover: Cell::new(None),
        }
    }

    pub(super) fn invalidate(&self) {
        self.life.invalidate();
        self.drags.borrow_mut().clear();
        self.virtual_preparing.take();
        self.hover.take();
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
                        self.hover.set(Some((files, attachable)));
                    }
                }
            }
            DropEvent::Leave { document, drag } => {
                self.drags.borrow_mut().remove(&(document, drag));
                self.hover.set(None);
            }
            DropEvent::VirtualPreparing {
                document,
                drag,
                active,
            } => {
                self.hover.set(None);
                if active {
                    self.virtual_preparing.set(Some((document, drag)));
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
                self.hover.set(None);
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
        if let Err(Work { content, binding }) = self.queue(Work {
            content,
            binding: Box::new(binding),
        }) && binding.current(app)
        {
            binding.deliver(app, failed(content));
        }
    }

    fn queue(&self, content: Work) -> Result<(), Work> {
        self.jobs.try_send(content).map_err(|error| match error {
            mpsc::TrySendError::Full(content) | mpsc::TrySendError::Disconnected(content) => {
                content
            }
        })?;
        self.busy.set(self.busy.get() + 1);
        Ok(())
    }

    pub fn drain(&self, app: &App) {
        let mut changed = false;
        while let Ok(result) = self.results.try_recv() {
            changed = true;
            self.busy.set(self.busy.get().saturating_sub(1));
            result.binding.deliver(app, result.value);
        }
        if changed {
            self.publish(app);
        }
    }

    pub fn state(&self) -> Value {
        if self.busy.get() > 0 || self.virtual_preparing.get().is_some() {
            json!({ "phase": "importing", "files": 0, "attachable": 0 })
        } else if let Some((files, attachable)) = self.hover.get() {
            json!({ "phase": "over", "files": files, "attachable": attachable })
        } else {
            json!({ "phase": "none", "files": 0, "attachable": 0 })
        }
    }

    fn publish(&self, app: &App) {
        app.send(&Surface::Panel, "files.drag", self.state(), true);
    }
}

fn import(importer: &impl Fn(&[PathBuf]) -> Result<Value, String>, content: DropContent) -> Value {
    match content {
        DropContent::Paths(batch) => {
            let mut result = if batch.paths.is_empty() {
                failure(&[])
            } else {
                importer(&batch.paths).unwrap_or_else(|_| failure(&batch.paths))
            };
            extend_failures(
                &mut result,
                batch
                    .failures
                    .into_iter()
                    .map(|item| json!({"name":item.name,"reason":item.reason})),
            );
            result
        }
        DropContent::Image { bytes, format } => {
            const NAME: &str = "Pasted image.png";
            let fallback = || failure(&[PathBuf::from(NAME)]);
            let Ok(directory) = tempfile::tempdir() else {
                return fallback();
            };
            let path = directory.path().join(NAME);
            if format == ImageFormat::Bitmap {
                let intermediate = directory.path().join("clipboard.bmp");
                if std::fs::write(&intermediate, bytes).is_err()
                    || drop_image::bmp_to_png(&intermediate, &path).is_err()
                {
                    return fallback();
                }
            } else if std::fs::write(&path, bytes).is_err() {
                return fallback();
            }
            if std::fs::metadata(&path).is_ok_and(|metadata| metadata.len() > 8 * 1024 * 1024) {
                return json!({"resources":[],"folders":[],"failures":[{"name":NAME,"reason":"tooLarge"}]});
            }
            importer(&[path]).unwrap_or_else(|_| fallback())
        }
    }
}

fn failed(content: DropContent) -> Value {
    match content {
        DropContent::Paths(batch) => {
            let mut result = failure(&batch.paths);
            extend_failures(
                &mut result,
                batch
                    .failures
                    .into_iter()
                    .map(|item| json!({"name":item.name,"reason":item.reason})),
            );
            result
        }
        DropContent::Image { .. } => failure(&[PathBuf::from("Pasted image.png")]),
    }
}

fn extend_failures(result: &mut Value, staging: impl Iterator<Item = Value>) {
    if let Some(failures) = result["failures"].as_array_mut() {
        failures.extend(staging);
    }
}

fn failure(paths: &[PathBuf]) -> Value {
    let failures: Vec<_> = paths
        .iter()
        .map(PathBuf::as_path)
        .map(|path: &Path| {
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            json!({ "name": name, "reason": "failed" })
        })
        .collect();
    json!({ "resources": [], "folders": [], "failures": failures })
}
