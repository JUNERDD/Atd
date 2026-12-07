use super::app_loop::App;
use crate::win32::{DropContent, DropEvent, ImageFormat, Surface, drop_image};
use serde_json::{Value, json};
use std::{
    cell::Cell,
    path::{Path, PathBuf},
    sync::{Arc, mpsc},
};

type Import = dyn Fn(&[PathBuf]) -> Result<Value, String> + Send;

pub struct FileImports {
    jobs: mpsc::SyncSender<DropContent>,
    results: mpsc::Receiver<Value>,
    busy: Cell<usize>,
    hover: Cell<Option<(u32, u32)>>,
}

impl FileImports {
    pub fn new(
        importer: impl Fn(&[PathBuf]) -> Result<Value, String> + Send + 'static,
        wake: Arc<dyn Fn() + Send + Sync>,
    ) -> Self {
        let (jobs, queue) = mpsc::sync_channel(8);
        let (answer, results) = mpsc::channel();
        std::thread::spawn(move || {
            for content in queue {
                let value = import(&importer, content);
                if answer.send(value).is_err() {
                    break;
                }
                wake();
            }
        });
        Self {
            jobs,
            results,
            busy: Cell::new(0),
            hover: Cell::new(None),
        }
    }

    pub fn event(&self, app: &App, event: DropEvent) {
        match event {
            DropEvent::Over { files, attachable } => self.hover.set(Some((files, attachable))),
            DropEvent::Leave => self.hover.set(None),
            DropEvent::Drop(content) => {
                self.hover.set(None);
                match self.jobs.try_send(content) {
                    Ok(()) => self.busy.set(self.busy.get() + 1),
                    Err(
                        mpsc::TrySendError::Full(content)
                        | mpsc::TrySendError::Disconnected(content),
                    ) => app.send(
                        &Surface::Panel,
                        "resources.imported",
                        failed(content),
                        false,
                    ),
                }
            }
        }
        self.publish(app);
    }

    pub fn drain(&self, app: &App) {
        let mut changed = false;
        while let Ok(result) = self.results.try_recv() {
            changed = true;
            self.busy.set(self.busy.get().saturating_sub(1));
            app.send(&Surface::Panel, "resources.imported", result, false);
        }
        if changed {
            self.publish(app);
        }
    }

    pub fn state(&self) -> Value {
        if self.busy.get() > 0 {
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

fn import(importer: &Import, content: DropContent) -> Value {
    match content {
        DropContent::Paths(paths) => importer(&paths).unwrap_or_else(|_| failure(&paths)),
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
        DropContent::Paths(paths) => failure(&paths),
        DropContent::Image { .. } => failure(&[PathBuf::from("Pasted image.png")]),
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
