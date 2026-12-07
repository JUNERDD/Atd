#[cfg(test)]
mod tests;
mod view;
use crate::{
    app::module_windows::{
        ModuleWindows,
        overlays::{Overlay, media::Kind},
    },
    capabilities::client::Service,
};
use ai_win_core::capabilities::surfaces::DocumentToken;
use ai_win_relay::{Endpoint, RelayState};
use serde_json::{Value, json};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
    mpsc::{Receiver, TryRecvError, sync_channel},
};
use tempfile::TempPath;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Mode {
    Closed,
    Compose,
    Preparing,
    Running,
    Stopping,
    Finished,
    PreparationFailed,
}

struct Preparation {
    live: Arc<AtomicBool>,
    receive: Receiver<Result<Vec<Value>, String>>,
}
impl Drop for Preparation {
    fn drop(&mut self) {
        self.live.store(false, Ordering::Release);
    }
}
pub(super) struct Questions {
    pub mode: Mode,
    source: &'static str,
    source_id: String,
    frames: Arc<Vec<TempPath>>,
    origin: Arc<AtomicBool>,
    files: Vec<Value>,
    preparation: Option<Preparation>,
    question: String,
    ask_id: String,
    active: bool,
    stop_sent: bool,
    answer: String,
    status: String,
}

impl Questions {
    pub fn new(
        kind: Kind,
        file: Value,
        frames: Arc<Vec<TempPath>>,
        origin: Arc<AtomicBool>,
    ) -> Result<Self, String> {
        let source_id = file["id"]
            .as_str()
            .filter(|id| {
                !id.is_empty()
                    && id.len() <= 128
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            })
            .ok_or("The confirmed resource is unavailable.")?
            .to_owned();
        if frames.len() > 3 {
            return Err("Too many recording keyframes.".into());
        }
        Ok(Self {
            mode: Mode::Closed,
            source: if kind.image() {
                "screenshot"
            } else {
                "recording"
            },
            source_id,
            frames,
            origin,
            files: if kind.image() { vec![file] } else { vec![] },
            preparation: None,
            question: String::new(),
            ask_id: String::new(),
            active: false,
            stop_sent: false,
            answer: String::new(),
            status: String::new(),
        })
    }

    pub fn reopen(&mut self) {
        self.mode = if self.active {
            if self.stop_sent {
                Mode::Stopping
            } else {
                Mode::Running
            }
        } else if self.ask_id.is_empty() {
            Mode::Compose
        } else {
            Mode::Finished
        };
    }

    pub fn close(&mut self, windows: &ModuleWindows, token: DocumentToken) {
        self.stop(windows, token);
        self.preparation.take();
        self.mode = Mode::Closed;
    }

    pub fn tick(
        &mut self,
        windows: &ModuleWindows,
        token: DocumentToken,
        relay: &Arc<RelayState>,
        endpoint: &Endpoint,
        overlay: &Overlay,
    ) -> bool {
        if let Some((index, input)) = overlay.take_submission() {
            match (self.mode, index, input) {
                (_, 0, None) => {
                    self.close(windows, token);
                    return true;
                }
                (Mode::Compose, 1, Some(input))
                    if !input.trim().is_empty() && input.encode_utf16().count() <= 100_000 =>
                {
                    self.question = input;
                    self.start(windows, token, relay, endpoint);
                    return true;
                }
                (Mode::PreparationFailed, 1, None) => {
                    self.start(windows, token, relay, endpoint);
                    return true;
                }
                (Mode::Running, 1, None) => {
                    self.stop(windows, token);
                    if self.stop_sent {
                        self.mode = Mode::Stopping;
                    }
                    return true;
                }
                (Mode::Finished, 1, None) => {
                    let _ = windows.send(token, "recording.askOpen", json!({"askId":self.ask_id}));
                    return false;
                }
                (Mode::Finished, 2, None) => {
                    self.mode = Mode::Compose;
                    return true;
                }
                _ => {}
            }
        }
        let Some(preparation) = self.preparation.as_ref() else {
            return false;
        };
        match preparation.receive.try_recv() {
            Err(TryRecvError::Empty) => return false,
            Ok(Ok(files)) => {
                self.files = files;
                self.submit(windows, token);
            }
            _ => self.mode = Mode::PreparationFailed,
        }
        self.preparation.take();
        true
    }
    fn stop(&mut self, windows: &ModuleWindows, token: DocumentToken) {
        if self.active && !self.stop_sent {
            self.stop_sent = windows
                .send(token, "recording.askStop", json!({ "askId": self.ask_id }))
                .is_ok();
        }
    }

    fn start(
        &mut self,
        windows: &ModuleWindows,
        token: DocumentToken,
        relay: &Arc<RelayState>,
        endpoint: &Endpoint,
    ) {
        self.ask_id.clear();
        self.stop_sent = false;
        self.answer.clear();
        self.status.clear();
        if !self.files.is_empty() {
            self.submit(windows, token);
            return;
        }
        let Ok(api) = Service::new(relay.clone()) else {
            self.mode = Mode::PreparationFailed;
            return;
        };
        if self.frames.is_empty() {
            self.mode = Mode::PreparationFailed;
            return;
        }
        let frames = self.frames.clone();
        let endpoint = endpoint.clone();
        let live = Arc::new(AtomicBool::new(true));
        let flag = live.clone();
        let origin = self.origin.clone();
        let (send, receive) = sync_channel(1);
        relay.spawn_blocking(move || {
            let current = || {
                flag.load(Ordering::Acquire)
                    && origin.load(Ordering::Acquire)
                    && ModuleWindows::capture_desktop_active()
                    && api.endpoint().as_ref() == Ok(&endpoint)
            };
            let result = (|| {
                if !current() {
                    return Err("The capture expired.".into());
                }
                let paths = frames.iter().map(|f| f.to_path_buf()).collect::<Vec<_>>();
                let result = api.imported_at(Some(&endpoint), &paths, false)?;
                let files = result["resources"]
                    .as_array()
                    .filter(|files| {
                        files.len() == paths.len()
                            && files.iter().all(|file| {
                                file["type"] == "image/png"
                                    && file["id"].as_str().is_some_and(|id| !id.is_empty())
                            })
                    })
                    .ok_or("Could not import the recording keyframes.")?;
                if !current() {
                    return Err("The capture expired.".into());
                }
                Ok(files.clone())
            })();
            let _ = send.send(result);
        });
        self.preparation = Some(Preparation { live, receive });
        self.mode = Mode::Preparing;
    }
    fn submit(&mut self, windows: &ModuleWindows, token: DocumentToken) {
        let Ok(id) = windows::core::GUID::new() else {
            self.mode = Mode::PreparationFailed;
            return;
        };
        let id = format!("{:032x}", id.to_u128());
        let event = json!({
            "askId": id,
            "source": self.source,
            "sourceId": self.source_id,
            "question": self.question,
            "files": self.files
        });
        if windows.send(token, "recording.ask", event).is_err() {
            self.mode = Mode::PreparationFailed;
            return;
        }
        self.active = true;
        self.ask_id = id;
        self.mode = Mode::Running;
    }
    pub fn answer(&mut self, args: &Value) -> Result<bool, String> {
        if args["askId"] != self.ask_id || self.ask_id.is_empty() || args["source"] != self.source {
            return Err("The capture question changed.".into());
        }
        if !self.active {
            return Ok(false);
        }
        let status = args["state"].as_str().ok_or("Missing answer state.")?;
        let text = args["text"]
            .as_str()
            .filter(|s| s.encode_utf16().count() <= 1_000_000)
            .ok_or("Invalid answer text.")?;
        match status {
            "thinking" | "streaming" => {}
            "done" | "failed" | "stopped" => {
                self.active = false;
                if self.mode != Mode::Closed {
                    self.mode = Mode::Finished;
                }
            }
            _ => return Err("Unknown answer state.".into()),
        }
        self.status = status.into();
        self.answer = text.into();
        Ok(true)
    }
}
