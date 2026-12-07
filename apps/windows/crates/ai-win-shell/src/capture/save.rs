use super::{encode, texture::Pixels};
use crate::capabilities::client::Service;
use ai_win_relay::{Endpoint, RelayState};
use serde_json::Value;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
    mpsc::{Receiver, sync_channel},
};
use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize};

pub(super) struct Import {
    pub(super) captured_at: String,
    live: Arc<AtomicBool>,
    response: Receiver<Result<Value, String>>,
}

impl Import {
    pub(super) fn poll(&self) -> Result<Option<Value>, String> {
        use std::sync::mpsc::TryRecvError;
        match self.response.try_recv() {
            Ok(result) => result.map(Some),
            Err(TryRecvError::Empty) => Ok(None),
            Err(TryRecvError::Disconnected) => Err("Screenshot import stopped.".into()),
        }
    }
}

impl Drop for Import {
    fn drop(&mut self) {
        self.live.store(false, Ordering::Release);
    }
}

pub(super) fn screenshot(
    relay: &Arc<RelayState>,
    api: Service,
    endpoint: Endpoint,
    pixels: Pixels,
    document: Arc<AtomicBool>,
    wake: Arc<dyn Fn() + Send + Sync>,
) -> Import {
    let live = Arc::new(AtomicBool::new(true));
    let response = capture_text(relay, api, endpoint, pixels, live.clone(), document, wake);
    Import {
        captured_at: crate::diagnostics::now(),
        live,
        response,
    }
}

fn import_image(
    api: &Service,
    endpoint: &Endpoint,
    path: &std::path::Path,
) -> Result<Value, String> {
    let imported = api.imported_at(Some(endpoint), &[path.to_path_buf()], false)?;
    let file = &imported["resources"][0];
    if file["id"].as_str().is_some_and(|id| !id.is_empty()) {
        return Ok(file.clone());
    }
    match imported["failures"][0]["reason"].as_str() {
        Some(reason) => Err(format!("The screenshot could not be imported ({reason}).")),
        None => Err("The screenshot could not be imported.".into()),
    }
}

pub(super) fn capture_text(
    relay: &Arc<RelayState>,
    api: Service,
    endpoint: Endpoint,
    pixels: Pixels,
    live: Arc<AtomicBool>,
    document: Arc<AtomicBool>,
    wake: Arc<dyn Fn() + Send + Sync>,
) -> Receiver<Result<Value, String>> {
    let (send, result) = sync_channel(1);
    relay.spawn_blocking(move || {
        let active = || {
            live.load(Ordering::Acquire)
                && document.load(Ordering::Acquire)
                && super::interactive()
                && api.endpoint().as_ref() == Ok(&endpoint)
        };
        let file = (|| {
            if !active() {
                return Err("The screenshot task is no longer active.".into());
            }
            let path = stage(pixels)?;
            if !active() {
                return Err("The screenshot task is no longer active.".into());
            }
            let file = import_image(&api, &endpoint, &path)?;
            if !active() {
                return Err("The screenshot task was cancelled.".into());
            }
            Ok(file)
        })();
        if send.send(file).is_ok() {
            wake();
        }
    });
    result
}

pub(super) type Encoded = std::sync::mpsc::Receiver<Result<tempfile::TempPath, String>>;

pub(super) fn encode_long(relay: &Arc<RelayState>, pixels: Pixels) -> Encoded {
    let (send, result) = std::sync::mpsc::sync_channel(1);
    relay.spawn_blocking(move || {
        let _ = send.send(stage(pixels));
    });
    result
}

fn stage(pixels: Pixels) -> Result<tempfile::TempPath, String> {
    // SAFETY: Balance this worker's successful COM initialization on the same thread.
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok() }.map_err(|e| e.to_string())?;
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            // SAFETY: The guard stays on its initializing thread.
            unsafe { CoUninitialize() }
        }
    }
    let _apartment = Apartment;
    let path = tempfile::Builder::new()
        .prefix("Screenshot-")
        .suffix(".png")
        .tempfile()
        .map_err(|_| "Could not create screenshot staging file.")?
        .into_temp_path();
    encode::png(&path, &pixels).map_err(|e| format!("Could not encode screenshot: {e}"))?;
    Ok(path)
}
