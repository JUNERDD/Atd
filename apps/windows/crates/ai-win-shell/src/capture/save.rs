use super::{encode, texture::Pixels};
use crate::{capabilities::client::Service, win32::apartment::ComMta};
use ai_win_relay::{Endpoint, RelayState};
use serde_json::Value;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
    mpsc::{Receiver, sync_channel},
};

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

pub(crate) fn stage(pixels: Pixels) -> Result<tempfile::TempPath, String> {
    let _apartment = ComMta::enter().map_err(|e| e.to_string())?;
    let path = tempfile::Builder::new()
        .prefix("Screenshot-")
        .suffix(".png")
        .tempfile()
        .map_err(|_| "Could not create screenshot staging file.")?
        .into_temp_path();
    encode::png(&path, &pixels).map_err(|e| format!("Could not encode screenshot: {e}"))?;
    Ok(path)
}
