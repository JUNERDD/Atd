mod capture_epoch;
pub(crate) mod desktop;
pub(crate) mod picker;
mod source;
use super::utils::{Reply, error, id, now};
use ai_win_core::capabilities::arbiter::{DeviceArbiter, DeviceResource, Lease};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use source::Source;
use std::{
    collections::BTreeMap,
    sync::{Arc, mpsc},
    time::{Duration, Instant},
};

pub(crate) struct Sharing {
    sources: BTreeMap<String, Source>,
    pub task: String,
    pub run: String,
    expires: Instant,
    privacy: Option<capture_epoch::Watch>,
    lease: Option<Lease>,
    devices: DeviceArbiter,
    picker: mpsc::SyncSender<picker::Selection>,
    wake: Arc<dyn Fn() + Send + Sync>,
}
impl Sharing {
    pub fn new(
        devices: DeviceArbiter,
        picker: mpsc::SyncSender<picker::Selection>,
        wake: Arc<dyn Fn() + Send + Sync>,
    ) -> Self {
        Self {
            sources: BTreeMap::new(),
            task: String::new(),
            run: String::new(),
            expires: Instant::now(),
            privacy: None,
            lease: None,
            devices,
            picker,
            wake,
        }
    }
    pub fn clear(&mut self) {
        self.sources.clear();
        self.privacy.take();
        self.lease.take();
        self.task.clear();
        self.run.clear();
    }
    pub fn maintain(&mut self) {
        self.sources.retain(|_, s| !s.closed());
        if self.sources.is_empty() || Instant::now() >= self.expires {
            self.clear()
        }
    }
    pub fn previews(&self) -> Vec<Value> {
        self.sources.iter().map(|(id,s)|json!({"sourceId":id,"label":s.label,"kind":"native","taskId":self.task,"runId":self.run})).collect()
    }
    fn sample(&mut self, after: &Value) -> Vec<Value> {
        if self.sources.is_empty() {
            return Vec::new();
        }
        let blocked = || {
            if !desktop::interactive() {
                Some("locked")
            } else if !desktop::capture_allowed() {
                Some("permission")
            } else {
                None
            }
        };
        let epoch = self
            .privacy
            .as_mut()
            .and_then(capture_epoch::Watch::start_sample);
        let mut reason = blocked().or(epoch.is_none().then_some("permission"));
        let mut values: Vec<_> = self
            .sources
            .iter_mut()
            .map(|(id, s)| {
                let mut v = json!({"sourceId":id,"label":s.label,"checkedAt":now()});
                let failure = if reason.is_some() {
                    reason
                } else if s.closed() {
                    Some("disconnected")
                } else if s
                    .update(epoch.map_or(i64::MAX, |(_, since)| since))
                    .is_err()
                {
                    Some("captureFailed")
                } else {
                    None
                };
                if failure.is_some() {
                    s.frame = None
                }
                if let Some((w, h, data, at)) = &s.frame
                    && failure.is_none()
                {
                    if after
                        .as_array()
                        .into_iter()
                        .flatten()
                        .any(|v| v["sourceId"] == *id && v["sequence"] == s.sequence)
                    {
                        v["state"] = json!("unchanged")
                    } else {
                        v["state"] = json!("frame");
                        v["width"] = json!(w);
                        v["height"] = json!(h);
                        v["mime"] = json!("image/jpeg");
                        v["base64"] = json!(STANDARD.encode(data));
                        v["capturedAt"] = json!(at);
                    }
                } else {
                    v["state"] = json!("unavailable");
                    v["reason"] = json!(failure.unwrap_or("starting"));
                }
                v["sequence"] = json!(s.sequence);
                v
            })
            .collect();
        reason = reason.or_else(blocked);
        let changed = epoch.is_none_or(|(generation, _)| {
            self.privacy
                .as_ref()
                .is_none_or(|watch| !watch.current(generation))
        });
        if reason.is_some() || changed {
            let unavailable = reason.unwrap_or("starting");
            for source in self.sources.values_mut() {
                source.frame = None;
            }
            // Closing the session and pool discards every queued frame across a protection change.
            for v in &mut values {
                *v = json!({"sourceId":v["sourceId"],"label":v["label"],"sequence":v["sequence"],
                    "checkedAt":now(),"state":"unavailable","reason":unavailable});
            }
            if reason.is_some() {
                self.clear();
            }
        }
        values
    }
    pub fn handle(&mut self, op: &Value, env: &Value, stop: &dyn Fn() -> bool) -> Reply {
        self.maintain();
        let same = self.run == env["runId"].as_str().unwrap_or("")
            && self.task == env["taskId"].as_str().unwrap_or("");
        if op["kind"] == "screenContext" {
            let sources: Vec<_> = if same && op["includeShared"] == true {
                self.sample(&Value::Null)
                    .into_iter()
                    .take(op["limit"].as_u64().unwrap_or(0).min(4) as usize)
                    .collect()
            } else {
                vec![]
            };
            let cursor: Vec<_> = sources
                .iter()
                .map(|s| json!({"sourceId":s["sourceId"],"sequence":s["sequence"]}))
                .collect();
            return Ok(json!({"kind":"screenContext","sources":sources,"sharedSources":cursor}));
        }
        let mut added = None;
        match op["mode"].as_str() {
            Some("start") => {
                if op.as_object().is_none_or(|v| v.len() != 2)
                    || env["unattended"] != false
                    || env.get("grantRef").is_some()
                    || env["executionId"] != format!("root:{}", env["runId"].as_str().unwrap_or(""))
                {
                    return Err(error(
                        "needsConsent",
                        "Screen sharing requires an attended task and a system selection.",
                    ));
                }
                if !desktop::interactive() {
                    return Err(error("locked", "Unlock the session to choose a source."));
                }
                if (!self.sources.is_empty() && !same) || self.sources.len() >= 4 {
                    return Err(error("busy", "Screen sharing is already in use."));
                }
                // Keep one claim across all sources; a cancelled additional selection cannot drop it.
                let first = if self.lease.is_none() {
                    Some(
                        self.devices
                            .claim(&[DeviceResource::ScreenCapture])
                            .map_err(|_| error("busy", "Screen capture is busy."))?,
                    )
                } else {
                    None
                };
                let Some(item) = picker::select(&self.picker, &*self.wake, stop)? else {
                    return Ok(ended("cancelled"));
                };
                if stop() || !desktop::capture_allowed() {
                    return Err(error(
                        "cancelled",
                        "Screen selection is no longer available.",
                    ));
                }
                let watcher = if self.privacy.is_none() {
                    Some(capture_epoch::Watch::new().ok_or_else(|| {
                        error(
                            "needsPermission",
                            "Windows could not monitor capture protection changes.",
                        )
                    })?)
                } else {
                    None
                };
                let source = Source::new(item).map_err(|_| {
                    error(
                        "needsPermission",
                        "Windows could not start capture for the selected source.",
                    )
                })?;
                if watcher.is_some() {
                    self.privacy = watcher;
                }
                if let Some(lease) = first {
                    self.lease = Some(lease);
                    self.expires = Instant::now() + Duration::from_secs(3600);
                }
                self.task = env["taskId"].as_str().unwrap_or("").into();
                self.run = env["runId"].as_str().unwrap_or("").into();
                let id = id();
                self.sources.insert(id.clone(), source);
                added = Some(id);
            }
            Some("stop") => {
                if same {
                    if let Some(id) = op["sourceId"].as_str() {
                        self.sources.remove(id);
                    } else {
                        self.clear()
                    }
                    self.maintain();
                }
                if !same || self.sources.is_empty() {
                    return Ok(ended("stopped"));
                }
            }
            Some("read") => {
                if !same || self.sources.is_empty() {
                    return Ok(ended("notStarted"));
                }
            }
            _ => return Err(error("unsupported", "Unknown screen sharing operation.")),
        }
        let end = Instant::now()
            + Duration::from_millis(op["timeoutMs"].as_u64().unwrap_or(0).min(30000));
        loop {
            if stop() {
                if let Some(ref id) = added {
                    self.sources.remove(id);
                    self.maintain();
                }
                return Err(error("cancelled", "Screen read cancelled."));
            }
            if Instant::now() >= self.expires {
                self.clear();
                return Ok(ended("finished"));
            }
            let sources = self.sample(&op["after"]);
            if stop() {
                if let Some(ref id) = added {
                    self.sources.remove(id);
                    self.maintain();
                }
                return Err(error(
                    "cancelled",
                    "Screen sharing was revoked during capture.",
                ));
            }
            if sources.iter().any(|s| s["state"] != "unchanged") || Instant::now() >= end {
                return Ok(json!({"kind":"screenShare","state":"sharing","sources":sources}));
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    }
    pub fn contains_source(&self, id: &str) -> bool {
        self.sources.contains_key(id)
    }

    pub fn frame_guard(&self) -> Option<Arc<dyn Fn() -> bool + Send + Sync>> {
        self.privacy.as_ref().map(capture_epoch::Watch::guard)
    }

    pub fn validate_delivery(&mut self, frames: &mut [Value]) {
        let is_shared = |frame: &Value| {
            frame["sourceId"]
                .as_str()
                .is_some_and(|id| self.sources.contains_key(id))
        };
        if !frames.iter().any(|frame| {
            is_shared(frame) && matches!(frame["state"].as_str(), Some("frame" | "unchanged"))
        }) {
            return;
        }
        let reason = if !desktop::interactive() {
            "locked"
        } else if !desktop::capture_allowed() {
            "permission"
        } else if Instant::now() >= self.expires {
            "disconnected"
        } else if self.privacy.as_ref().is_none_or(|watch| !watch.unchanged()) {
            "starting"
        } else {
            return;
        };
        for frame in frames.iter_mut().filter(|frame| is_shared(frame)) {
            *frame = json!({"sourceId":frame["sourceId"],"label":frame["label"],"sequence":frame["sequence"],
                "checkedAt":now(),"state":"unavailable","reason":reason});
        }
        for source in self.sources.values_mut() {
            source.frame = None;
        }
        if reason != "starting" {
            self.clear();
        }
    }

    pub fn monitor(&mut self) -> Vec<Value> {
        self.sample(&Value::Null)
    }
}
fn ended(reason: &str) -> Value {
    json!({"kind":"screenShare","state":"ended","reason":reason})
}

#[cfg(test)]
mod tests;
