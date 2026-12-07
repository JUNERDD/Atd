use super::{bundle, now};
use crate::capabilities::{Host, file_dialogs};
use ai_win_core::capabilities::arbiter::DeviceResource;
use ai_win_relay::{RelayState, Responder};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    path::PathBuf,
    sync::{Arc, mpsc},
};
use windows::Win32::Foundation::HWND;

const NAME: &str = "Atd-diagnostics.zip";
type Reply = Result<Value, String>;

// COM responders stay on the UI thread. Only scrubbed file I/O and ZIP work use the blocking pool.
pub struct Jobs {
    worker: Arc<RelayState>,
    wake: Arc<dyn Fn() + Send + Sync>,
    pending: RefCell<Vec<(mpsc::Receiver<Reply>, Responder)>>,
}

impl Jobs {
    pub fn new(worker: Arc<RelayState>, wake: Arc<dyn Fn() + Send + Sync>) -> Self {
        Self {
            worker,
            wake,
            pending: RefCell::default(),
        }
    }
    pub fn start(&self, host: &Host, owner: HWND, method: &str, params: &Value, reply: Responder) {
        if self.pending.borrow().len() >= 2 {
            reply.error("Another diagnostic operation is still running.");
            return;
        }
        let destination = if method == "diagnostics.exportBundle" {
            let selected = host
                .claim(DeviceResource::Dialog)
                .and_then(|_lease| file_dialogs::save(owner, NAME));
            match selected {
                Ok(Some(path)) => Some(path),
                Ok(None) => {
                    reply.result(json!({"outcome":"cancelled"}));
                    return;
                }
                Err(err) => {
                    reply.error(&err);
                    return;
                }
            }
        } else {
            None
        };
        let (dir, report) = host.diagnostics_input();
        let breadcrumbs = params["rendererBreadcrumbs"].clone();
        let (send, receive) = mpsc::channel();
        self.pending.borrow_mut().push((receive, reply));
        let wake = self.wake.clone();
        self.worker.spawn_blocking(move || {
            let result = package(destination, dir, report, breadcrumbs);
            let _ = send.send(result);
            wake();
        });
    }
    pub fn drain(&self) {
        self.pending.borrow_mut().retain(|(rx, reply)| {
            match rx.try_recv() {
                Ok(Ok(value)) => {
                    reply.result(value);
                }
                Ok(Err(error)) => {
                    reply.error(&error);
                }
                Err(mpsc::TryRecvError::Empty) => return true,
                Err(mpsc::TryRecvError::Disconnected) => {
                    reply.error("Diagnostics worker stopped.");
                }
            }
            false
        });
    }
}

fn package(destination: Option<PathBuf>, dir: PathBuf, report: Value, breadcrumbs: Value) -> Reply {
    let bundle = bundle(&dir, &report, &breadcrumbs);
    let Some(path) = destination else {
        return Ok(bundle.preview(&now(), NAME));
    };
    let bytes = bundle.archive().map_err(|e| e.to_string())?;
    crate::capabilities::write_download(&path, &bytes)?;
    Ok(
        json!({"outcome":"saved","fileName":path.file_name().unwrap_or_default().to_string_lossy(),
        "archiveBytes":bytes.len(),"omittedFileCount":bundle.omitted()}),
    )
}
