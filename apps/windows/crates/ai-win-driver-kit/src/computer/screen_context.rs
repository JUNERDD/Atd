//! Portable mixed screen-context coordination across shared sources, native windows, and selected Chrome pages.

use super::{
    admission::Envelope,
    frame_proofs::{Guard, Sources},
    read_capture::{Current, ReadScope, SharedCapture},
    validation::{Reply, error},
};
use crate::DriverCaptureResult;
use ai_win_core::capabilities::arbiter::DeviceArbiter;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fmt,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Instant,
};

static FRAME: AtomicU64 = AtomicU64::new(1);

/// Trait abstracting a live screen-sharing board for portable mixed-context sampling.
pub trait SharingSession {
    fn devices(&self) -> &DeviceArbiter;
    fn lease(&self) -> Option<&SharedCapture>;
    fn task_id(&self) -> &str;
    fn run_id(&self) -> &str;
    fn any_source_live(&self) -> Current;
    fn maintain(&mut self);
    fn sample(&mut self, after: &Value) -> Vec<Value>;
    fn shared_cursors(&self) -> Vec<Value>;

    fn read_scope(&self, include_shared: bool) -> ReadScope {
        if include_shared && let Some(owner) = self.lease() {
            return owner.scope(self.any_source_live());
        }
        ReadScope::independent(self.devices())
    }

    fn context(&mut self, op: &Value, task_id: &str, run_id: &str) -> Value {
        self.maintain();
        let same = run_id == self.run_id() && task_id == self.task_id();
        let (sources, cursor) = if same && op["includeShared"] == true {
            let sources = self
                .sample(&Value::Null)
                .into_iter()
                .take(op["limit"].as_u64().unwrap_or(0).min(4) as usize)
                .collect::<Vec<_>>();
            (sources, self.shared_cursors())
        } else {
            (Vec::new(), Vec::new())
        };
        json!({"kind": "screenContext", "sources": sources, "sharedSources": cursor})
    }
}

/// Trait abstracting an observed native window target for portable screen-context capture.
pub trait NativeWindowTarget {
    fn task_id(&self) -> &str;
    fn run_id(&self) -> &str;
    fn label(&self) -> &Value;
    fn observed(&self) -> bool;
    fn expires(&self) -> Instant;
    fn live(&self) -> bool;
    fn capture(&mut self, stop: &dyn Fn() -> bool) -> Result<DriverCaptureResult, Value>;
}

/// Host callbacks required during a mixed `screenContext` read.
pub trait ContextRuntime {
    fn now(&self) -> String;
    fn desktop_interactive(&self) -> bool;
    fn preview_jpeg(&self, base64: &str) -> Option<(u32, u32, String)>;
    fn chrome_context_observation(
        &self,
        op: &Value,
        task_id: &str,
        run_id: &str,
        stop: &dyn Fn() -> bool,
        scope: &ReadScope,
    ) -> Result<(Value, Current), Value>;
}

pub struct BrowserSource {
    pub preview: Value,
    pub reference: Value,
    pub observed: bool,
    pub expires: Instant,
    pub last_frame: Option<(Instant, Value, Guard)>,
}

impl fmt::Debug for BrowserSource {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("BrowserSource")
            .field("reference", &self.reference)
            .field("observed", &self.observed)
            .field("has_last_frame", &self.last_frame.is_some())
            .finish()
    }
}

impl BrowserSource {
    pub fn frame_guard(
        &self,
        reply: &Value,
        scope: Option<&Guard>,
        preview_guard: impl FnOnce(&Value, &Value) -> Option<Current>,
    ) -> Option<Guard> {
        let prior = scope?.clone();
        let observation = reply["observation"]["ref"]["id"].as_str()?;
        let env = json!({
            "taskId": self.preview["taskId"],
            "runId": self.preview["runId"],
            "observationRefId": observation,
        });
        let document = preview_guard(&env, &self.reference)?;
        Some(Arc::new(move || prior() && document()))
    }

    pub fn image(
        &self,
        reply: &Value,
        preview_jpeg: impl FnOnce(&str) -> Option<(u32, u32, String)>,
        now: impl FnOnce() -> String,
    ) -> Option<Value> {
        let data = reply["observation"]["screenshot"]["base64"].as_str()?;
        let jpeg = preview_jpeg(data)?;
        Some(visual_frame(
            &self.preview["label"],
            self.reference["id"].as_str()?,
            Ok(jpeg),
            now(),
        ))
    }

    pub fn cache_frame(
        &mut self,
        frame: Option<Value>,
        proof: Option<Guard>,
        stopped: impl Fn() -> bool + Send + Sync + 'static,
    ) {
        self.last_frame = frame.zip(proof).and_then(|(frame, proof)| {
            let valid: Guard = Arc::new(move || !stopped() && proof());
            valid().then(|| (Instant::now(), frame, valid))
        });
    }

    pub fn owns_ids(&self, task_id: &str, run_id: &str) -> bool {
        self.preview["taskId"].as_str() == Some(task_id)
            && self.preview["runId"].as_str() == Some(run_id)
    }

    pub fn owns_envelope(&self, env: &Envelope) -> bool {
        self.owns_ids(&env.task_id, &env.run_id)
    }
}

pub fn visual_frame(
    label: &Value,
    id: &str,
    image: Result<(u32, u32, String), Value>,
    at: String,
) -> Value {
    let mut frame = json!({
        "sourceId": id,
        "label": label,
        "checkedAt": at,
        "sequence": FRAME.fetch_add(1, Ordering::Relaxed),
    });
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

pub fn window_frame<T: NativeWindowTarget>(
    target: &mut T,
    id: &str,
    scope: &ReadScope,
    runtime: &impl ContextRuntime,
    stop: &dyn Fn() -> bool,
) -> Value {
    let result = scope
        .claim(target.task_id(), target.run_id())
        .map_err(|reason| {
            if scope.current() {
                error("busy", reason)
            } else {
                error("targetUnavailable", reason)
            }
        })
        .and_then(|_lease| {
            if !runtime.desktop_interactive() {
                return Err(error("locked", "Unlock the normal desktop."));
            }
            if stop() || !target.live() || !scope.current() {
                return Err(error(
                    "targetUnavailable",
                    "The source is no longer available.",
                ));
            }
            let expires = target.expires();
            let f = target.capture(&|| stop() || !scope.current() || Instant::now() >= expires)?;
            if !runtime.desktop_interactive() {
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
    visual_frame(target.label(), id, result, runtime.now())
}

#[allow(clippy::too_many_arguments)]
pub fn collect_screen_context<S: SharingSession, T: NativeWindowTarget, R: ContextRuntime>(
    sharing: &mut S,
    targets: &mut BTreeMap<String, T>,
    browsers: &BTreeMap<String, BrowserSource>,
    runtime: &R,
    op: &Value,
    task_id: &str,
    run_id: &str,
    stop: &dyn Fn() -> bool,
    scopes: &mut Sources,
) -> Reply {
    let limit = op["limit"]
        .as_u64()
        .filter(|n| (1..=4).contains(n))
        .ok_or_else(|| error("unsupported", "Invalid source limit."))? as usize;
    let ids = op["targetRefIds"]
        .as_array()
        .filter(|a| a.len() <= 4)
        .ok_or_else(|| error("unsupported", "Invalid source list."))?;
    // Bind the existing session before sampling: losing the last source cannot fall back
    // to a fresh independent claim in the same read.
    let read = sharing.read_scope(op["includeShared"] == true);
    let mut result = sharing.context(op, task_id, run_id);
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
        if let Some(t) = targets
            .get_mut(id)
            .filter(|t| t.task_id() == task_id && t.run_id() == run_id && t.live() && t.observed())
        {
            let prior = scopes.get(id);
            let ended = || stop() || prior.is_none_or(|guard| !guard());
            sources.push(window_frame(t, id, &read, runtime, &ended));
            if let Some(guard) = scopes.get_mut(id) {
                *guard = read.guard(guard.clone());
            }
        } else if let Some(b) = browsers
            .get(id)
            .filter(|b| b.owns_ids(task_id, run_id) && b.observed && Instant::now() < b.expires)
        {
            let image = if b.reference["engine"] == "chrome" && runtime.desktop_interactive() {
                let observe = json!({
                    "kind": "observe",
                    "targetRef": b.reference,
                    "include": {"tree": false, "screenshot": true, "text": false},
                });
                let prior = scopes.get(id).cloned();
                let ended = || {
                    stop()
                        || !read.current()
                        || prior.as_ref().is_none_or(|guard| !guard())
                        || Instant::now() >= b.expires
                };
                runtime
                    .chrome_context_observation(&observe, task_id, run_id, &ended, &read)
                    .ok()
                    .filter(|_| !ended())
                    .and_then(|(v, document)| {
                        let prior = scopes.get(id)?.clone();
                        let guard: Guard = Arc::new(move || prior() && document());
                        if !guard() {
                            return None;
                        }
                        let jpeg = runtime
                            .preview_jpeg(v["observation"]["screenshot"]["base64"].as_str()?)?;
                        scopes.insert(id.to_owned(), guard);
                        Some(jpeg)
                    })
            } else {
                None
            };
            sources.push(visual_frame(
                &b.preview["label"],
                id,
                image.ok_or_else(|| error("targetUnavailable", "No current browser frame.")),
                runtime.now(),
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
