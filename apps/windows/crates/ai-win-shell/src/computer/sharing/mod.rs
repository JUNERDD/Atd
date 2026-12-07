mod capture_epoch;
mod delivery;
pub(crate) mod desktop;
mod output;
pub(crate) mod picker;
mod source;
use super::utils::{Reply, error, id, now};
use ai_win_core::capabilities::arbiter::{DeviceArbiter, DeviceResource, Lease};
use base64::{Engine, engine::general_purpose::STANDARD};
pub(crate) use capture_epoch::Watch;
pub(crate) use delivery::WatchGuard;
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
    privacy: Option<Watch>,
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
        self.privacy.take();
        for source in self.sources.values() {
            source.revoke();
        }
        self.sources.clear();
        self.lease.take();
        self.task.clear();
        self.run.clear();
    }
    fn remove_source(&mut self, id: &str) {
        if let Some(source) = self.sources.get(id) {
            source.revoke();
        }
        self.sources.remove(id);
    }

    pub fn maintain(&mut self) {
        self.sources.retain(|_, s| !s.closed());
        if self.sources.is_empty() || Instant::now() >= self.expires {
            self.clear()
        }
    }
    pub fn previews(&self) -> Vec<Value> {
        self.sources.iter().filter(|(_, source)| !source.closed()).map(|(id,s)|json!({"sourceId":id,"label":s.label,"kind":"native","taskId":self.task,"runId":self.run})).collect()
    }
    fn sample(&mut self, after: &Value) -> Vec<Value> {
        if self.sources.is_empty() {
            return Vec::new();
        }
        let mut reason = self.capture_block();
        let epoch = if reason.is_none() {
            self.privacy
                .as_mut()
                .and_then(capture_epoch::Watch::start_sample)
        } else {
            None
        };
        reason = reason.or(epoch.is_none().then_some("permission"));
        let expires = self.expires;
        let mut values: Vec<_> = self
            .sources
            .iter_mut()
            .map(|(id, s)| {
                let mut v = json!({"sourceId":id,"label":s.label,"checkedAt":now()});
                let failure = if Instant::now() >= expires {
                    Some("disconnected")
                } else if let Some(reason) = reason {
                    Some(reason)
                } else if let Some((generation, since)) = epoch {
                    let update = s.update(generation, since);
                    if s.closed() {
                        Some("disconnected")
                    } else {
                        update.err().map(|_| "captureFailed")
                    }
                } else {
                    Some("permission")
                };
                if failure.is_some() {
                    s.discard_frame();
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
        reason = reason.or_else(|| self.capture_block());
        let changed = epoch.is_none_or(|(generation, _)| {
            self.privacy
                .as_ref()
                .is_none_or(|watch| !watch.current(generation))
        });
        if reason.is_some() || changed {
            let unavailable = reason.unwrap_or("starting");
            for source in self.sources.values_mut() {
                source.discard_frame();
            }
            // Reset cached pixels before any sample under the next protection cutoff.
            for v in &mut values {
                delivery::redact(v, now(), unavailable);
            }
            if reason.is_some() {
                self.clear();
            }
        }
        self.maintain();
        values
    }
    pub fn handle(&mut self, op: &Value, env: &Value, stop: &dyn Fn() -> bool) -> Reply {
        self.maintain();
        let same = self.run == env["runId"].as_str().unwrap_or("")
            && self.task == env["taskId"].as_str().unwrap_or("");
        if op["kind"] == "screenContext" {
            let (sources, cursor) = if same && op["includeShared"] == true {
                let sources = self
                    .sample(&Value::Null)
                    .into_iter()
                    .take(op["limit"].as_u64().unwrap_or(0).min(4) as usize)
                    .collect::<Vec<_>>();
                (sources, self.shared_cursors())
            } else {
                (vec![], vec![])
            };
            return Ok(json!({"kind":"screenContext","sources":sources,"sharedSources":cursor}));
        }
        match op["mode"].as_str() {
            Some("start") => return self.start(op, env, stop, same),
            Some("stop") => {
                if same {
                    if let Some(id) = op["sourceId"].as_str() {
                        self.remove_source(id);
                    } else {
                        self.clear();
                    }
                    self.maintain();
                }
                return if same && !self.sources.is_empty() {
                    Ok(self.selection_ack())
                } else {
                    Ok(ended("stopped"))
                };
            }
            Some("read") if same && !self.sources.is_empty() => {}
            Some("read") => return Ok(ended("notStarted")),
            _ => return Err(error("unsupported", "Unknown screen sharing operation.")),
        }
        let end = Instant::now()
            + Duration::from_millis(op["timeoutMs"].as_u64().unwrap_or(0).min(30000));
        loop {
            if stop() {
                return Err(error("cancelled", "Screen read cancelled."));
            }
            if Instant::now() >= self.expires {
                self.clear();
                return Ok(ended("finished"));
            }
            let sources = self.sample(&op["after"]);
            if stop() {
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
    fn start(&mut self, op: &Value, env: &Value, stop: &dyn Fn() -> bool, same: bool) -> Reply {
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
        let consent = capture_epoch::qpc_time()
            .filter(|ticks| *ticks > 0)
            .ok_or_else(|| error("needsPermission", "Windows capture time is unavailable."))?;
        if stop() || !desktop::capture_allowed() {
            return Err(error(
                "cancelled",
                "Screen selection is no longer available.",
            ));
        }
        if self.lease.is_some() && Instant::now() >= self.expires {
            self.clear();
            return Ok(ended("finished"));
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
        let source = Source::new(item, consent).map_err(|_| {
            error(
                "needsPermission",
                "Windows could not start capture for the selected source.",
            )
        })?;
        if stop() || !desktop::capture_allowed() {
            return Err(error(
                "cancelled",
                "Screen sharing ended before selection completed.",
            ));
        }
        if self.lease.is_some() && Instant::now() >= self.expires {
            drop(source);
            self.clear();
            return Ok(ended("finished"));
        }
        if watcher.is_some() {
            self.privacy = watcher;
        }
        if let Some(lease) = first {
            self.lease = Some(lease);
            self.expires = Instant::now() + Duration::from_secs(3600);
        }
        self.task = env["taskId"].as_str().unwrap_or("").into();
        self.run = env["runId"].as_str().unwrap_or("").into();
        let id = delivery::source_id(&id());
        self.sources.insert(id.clone(), source);
        self.maintain();
        if self.sources.is_empty() {
            Ok(ended("disconnected"))
        } else if !self.sources.contains_key(&id) {
            Err(error(
                "targetUnavailable",
                "The newly selected source closed.",
            ))
        } else {
            Ok(self.selection_ack())
        }
    }

    pub fn monitor(&mut self) -> Vec<Value> {
        self.sample(&Value::Null)
    }
}
impl Drop for Sharing {
    fn drop(&mut self) {
        self.clear();
    }
}

fn ended(reason: &str) -> Value {
    json!({"kind":"screenShare","state":"ended","reason":reason})
}

#[cfg(test)]
mod tests;
