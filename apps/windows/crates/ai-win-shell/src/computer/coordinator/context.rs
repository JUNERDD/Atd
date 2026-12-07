use super::super::read_capture::ReadScope;
use super::{
    super::utils::{Reply, error, now},
    Worker, chrome, desktop,
    native::Target,
};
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
    pub fn cache_frame(
        &mut self,
        frame: Option<Value>,
        proof: Option<super::visual_delivery::Guard>,
        stopped: impl Fn() -> bool + Send + Sync + 'static,
    ) {
        self.last_frame = frame.zip(proof).and_then(|(frame, proof)| {
            let valid: super::visual_delivery::Guard =
                std::sync::Arc::new(move || !stopped() && proof());
            valid().then(|| (std::time::Instant::now(), frame, valid))
        });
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
    scope: &ReadScope,
    stop: &dyn Fn() -> bool,
) -> Value {
    let result = scope
        .claim(&target.task, &target.run)
        .map_err(|reason| {
            if scope.current() {
                error("busy", reason)
            } else {
                error("targetUnavailable", reason)
            }
        })
        .and_then(|_lease| {
            if !desktop::interactive() {
                return Err(error("locked", "Unlock the normal desktop."));
            }
            if stop() || !target.live() || !scope.current() {
                return Err(error(
                    "targetUnavailable",
                    "The source is no longer available.",
                ));
            }
            let expires = target.expires;
            let f = target
                .capture(&|| stop() || !scope.current() || std::time::Instant::now() >= expires)?;
            if !desktop::interactive() {
                return Err(error("locked", "Unlock the normal desktop."));
            }
            if stop() || !scope.current() || !target.live() {
                return Err(error(
                    "targetUnavailable",
                    "The source is no longer available.",
                ));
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
        // Bind the existing session before sampling: losing the last source cannot fall back
        // to a fresh independent claim in the same read.
        let read = self.sharing.read_scope(op["includeShared"] == true);
        let mut result = self.sharing.context(op, env);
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
                let prior = scopes.get(id);
                let ended = || stop() || prior.is_none_or(|guard| !guard());
                sources.push(window_frame(t, id, &read, &ended));
                if let Some(guard) = scopes.get_mut(id) {
                    *guard = read.guard(guard.clone());
                }
            } else if let Some(b) = self
                .browsers
                .get(id)
                .filter(|b| b.owns(env) && b.observed && std::time::Instant::now() < b.expires)
            {
                let image = if b.reference["engine"] == "chrome" && desktop::interactive() {
                    let observe = json!({"kind":"observe","targetRef":b.reference,"include":{"tree":false,"screenshot":true,"text":false}});
                    let prior = scopes.get(id).cloned();
                    let ended = || {
                        stop()
                            || !read.current()
                            || prior.as_ref().is_none_or(|guard| !guard())
                            || std::time::Instant::now() >= b.expires
                    };
                    chrome::context_observation(&observe, env, &ended, &read)
                        .ok()
                        .filter(|_| !ended())
                        .and_then(|(v, document)| {
                            let prior = scopes.get(id)?.clone();
                            let guard: super::visual_delivery::Guard =
                                std::sync::Arc::new(move || prior() && document());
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
