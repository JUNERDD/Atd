use super::{
    super::utils::{Reply, error, now},
    Worker, chrome, desktop,
    native::Target,
};
use ai_win_core::capabilities::arbiter::{DeviceArbiter, DeviceResource};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicU64, Ordering};

static FRAME: AtomicU64 = AtomicU64::new(1);

pub(super) struct BrowserSource {
    pub preview: Value,
    pub reference: Value,
    pub observed: bool,
    pub expires: std::time::Instant,
    pub last_frame: Option<(std::time::Instant, Value, super::visual_delivery::Guard)>,
}

impl BrowserSource {
    pub fn frame_guard(
        &self,
        reply: &Value,
        scope: Option<&super::visual_delivery::Guard>,
    ) -> Option<super::visual_delivery::Guard> {
        let prior = scope?.clone();
        let observation = reply["observation"]["ref"]["id"].as_str()?;
        let env = json!({"taskId":self.preview["taskId"], "runId":self.preview["runId"], "observationRefId":observation});
        let document = chrome::preview_guard(&env, &self.reference)?;
        Some(std::sync::Arc::new(move || prior() && document()))
    }

    pub fn image(&self, reply: &Value) -> Option<Value> {
        let data = reply["observation"]["screenshot"]["base64"].as_str()?;
        let jpeg = super::super::imaging::preview_jpeg(data).ok()?;
        Some(visual(
            &self.preview["label"],
            self.reference["id"].as_str()?,
            Ok(jpeg),
        ))
    }
    pub fn owns(&self, env: &Value) -> bool {
        self.preview["taskId"] == env["taskId"] && self.preview["runId"] == env["runId"]
    }
}

fn visual(label: &Value, id: &str, image: Result<(u32, u32, String), Value>) -> Value {
    let at = now();
    let mut frame = json!({"sourceId":id, "label":label,"checkedAt":at,
        "sequence":FRAME.fetch_add(1, Ordering::Relaxed)});
    match image {
        Ok((w, h, jpeg))
            if !jpeg.is_empty()
                && jpeg.len() <= 1_398_104
                && (1..=1280).contains(&w)
                && (1..=1280).contains(&h) =>
        {
            frame["state"] = json!("frame");
            frame["capturedAt"] = json!(at);
            frame["mime"] = json!("image/jpeg");
            frame["width"] = json!(w);
            frame["height"] = json!(h);
            frame["base64"] = json!(jpeg);
        }
        other => {
            frame["state"] = json!("unavailable");
            let code = other.err().unwrap_or(Value::Null);
            frame["reason"] = json!(match code["code"].as_str() {
                Some("locked") => "locked",
                Some("needsPermission") => "permission",
                Some("targetChanged" | "targetUnavailable") => "targetUnavailable",
                _ => "captureFailed",
            });
        }
    }
    frame
}

pub(super) fn window_frame(
    target: &mut Target,
    id: &str,
    devices: &DeviceArbiter,
    stop: &dyn Fn() -> bool,
) -> Value {
    let result = devices
        .claim(&[DeviceResource::ScreenCapture])
        .map_err(|_| error("busy", "Screen capture is busy."))
        .and_then(|_lease| {
            if !desktop::interactive() {
                return Err(error("locked", "Unlock the normal desktop."));
            }
            let expires = target.expires;
            let f = target.capture(&|| stop() || std::time::Instant::now() >= expires)?;
            if stop() || !target.live() || !desktop::interactive() {
                return Err(error("locked", "The source is no longer available."));
            }
            Ok((f.pixel_width, f.pixel_height, f.jpeg_base64))
        });
    visual(&target.binding["label"], id, result)
}

impl Worker {
    pub(super) fn context(
        &mut self,
        op: &Value,
        env: &Value,
        stop: &dyn Fn() -> bool,
        scopes: &mut super::visual_delivery::Sources,
    ) -> Reply {
        let limit = op["limit"]
            .as_u64()
            .filter(|n| (1..=4).contains(n))
            .ok_or_else(|| error("unsupported", "Invalid source limit."))?
            as usize;
        let ids = op["targetRefIds"]
            .as_array()
            .filter(|a| a.len() <= 4)
            .ok_or_else(|| error("unsupported", "Invalid source list."))?;
        let mut result = self.sharing.handle(op, env, stop)?;
        let sources = result["sources"]
            .as_array_mut()
            .expect("sharing produces an array");
        for id in ids.iter().filter_map(Value::as_str) {
            if stop() {
                return Err(error("cancelled", "Visual monitoring ended."));
            }
            if sources.len() >= limit {
                break;
            }
            if sources.iter().any(|s| s["sourceId"] == id) {
                continue;
            }
            if let Some(t) = self.targets.get_mut(id).filter(|t| {
                t.task == env["taskId"] && t.run == env["runId"] && t.live() && t.observed
            }) {
                sources.push(window_frame(t, id, &self.devices, stop));
            } else if let Some(b) = self
                .browsers
                .get(id)
                .filter(|b| b.owns(env) && b.observed && std::time::Instant::now() < b.expires)
            {
                let image = if b.reference["engine"] == "chrome" && desktop::interactive() {
                    let observe = json!({"kind":"observe","targetRef":b.reference,"include":{"tree":false,"screenshot":true,"text":false}});
                    let ended = || stop() || std::time::Instant::now() >= b.expires;
                    chrome::request(&observe, env, self.journal.generation, &ended)
                        .and_then(Result::ok)
                        .filter(|_| !ended())
                        .and_then(|v| {
                            let guard = b.frame_guard(&v, scopes.get(id))?;
                            if !guard() {
                                return None;
                            }
                            let jpeg = super::super::imaging::preview_jpeg(
                                v["observation"]["screenshot"]["base64"].as_str()?,
                            )
                            .ok()?;
                            scopes.insert(id.to_owned(), guard);
                            Some(jpeg)
                        })
                } else {
                    None
                };
                sources.push(visual(
                    &b.preview["label"],
                    id,
                    image.ok_or_else(|| error("targetUnavailable", "No current browser frame.")),
                ));
            }
        }
        if stop() {
            return Err(error(
                "cancelled",
                "Visual monitoring ended during capture.",
            ));
        }
        Ok(result)
    }
}
