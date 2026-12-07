use ai_win_core::capabilities::arbiter::DeviceResource;
use serde_json::{Value, json};
use std::time::Instant;
use tokio::sync::oneshot;

use super::super::{super::browser, cdp_relay};
use super::{
    Channel, Inner,
    captures::Capture,
    observation::result,
    recovery::{Kind, Recorded},
    runs::{Run, public_url, web_url},
    store, valid_id,
};

pub(super) type Reply = Result<Value, Value>;

pub fn handles(op: &Value) -> bool {
    match op["kind"].as_str() {
        Some("prepareAccess") => op["target"]["browser"] == "chrome",
        Some("openAccess") => op["binding"]["channel"] == "chrome",
        Some("targets") => op["bindings"]
            .as_array()
            .is_some_and(|bindings| bindings.iter().any(|b| b["channel"] == "chrome")),
        Some("observe" | "release") => op["targetRef"]["engine"] == "chrome",
        _ => false,
    }
}

pub fn unavailable() -> Value {
    json!({"code":"targetUnavailable","reason":"chromeDisconnected","message":"Ask from the selected tab in a paired Atd for Chrome window."})
}

pub(super) fn not_allowed() -> Value {
    json!({"code":"targetUnavailable","message":"The selected Chrome tab is hidden, changed, expired, or released."})
}

pub(super) fn error(code: &str, message: &str) -> Value {
    json!({"code":code,"message":message})
}

impl Channel {
    pub fn preview_current(&self, env: &Value, reference: &Value) -> bool {
        let mut state = self.inner.lock().unwrap();
        active(&mut state, env).is_some_and(|r| {
            r.target.as_ref() == Some(reference)
                && r.tab.as_ref().is_some_and(|t| {
                    t.visible && t.target.as_deref() == reference["browser"]["pageId"].as_str()
                })
        })
    }
    pub fn owns_action(&self, op: &Value, envelope: &Value) -> bool {
        if op["kind"] != "act" {
            return false;
        }
        active(&mut self.inner.lock().unwrap(), envelope)
            .and_then(|run| run.target.as_ref())
            .is_some_and(|target| target["id"] == op["action"]["targetRefId"])
    }

    pub fn request(
        &self,
        op: &Value,
        envelope: &Value,
        host_generation: u64,
        stopped: &dyn Fn() -> bool,
    ) -> Reply {
        let run_id = envelope["runId"].as_str().ok_or_else(not_allowed)?;
        if envelope["unattended"] != false {
            return Err(error(
                "notQualified",
                "Atd for Chrome serves attended requests only.",
            ));
        }
        if stopped() {
            return Err(error(
                "cancelled",
                "The selected Chrome request was cancelled.",
            ));
        }
        if op["kind"] == "observe" {
            return self.observe(op, envelope, stopped);
        }
        if op["kind"] == "act" {
            return self.scroll(op, envelope, stopped);
        }
        let mut state = self.inner.lock().unwrap();
        let can_scroll = state
            .runs
            .active
            .get(run_id)
            .and_then(|run| state.profiles.get(&run.installation))
            .is_some_and(|profile| profile.scroll_supported);
        let Some(run) = active(&mut state, envelope) else {
            return if op["kind"] == "targets" {
                Ok(refs(op, None))
            } else {
                Err(unavailable())
            };
        };
        let tab = run.tab.as_ref().ok_or_else(not_allowed)?;
        let page = web_url(&tab.url).ok_or_else(not_allowed)?;
        let origin = page.origin().ascii_serialization();
        let public = public_url(&tab.url).ok_or_else(not_allowed)?;
        match op["kind"].as_str() {
            Some("prepareAccess") if op["target"]["url"] == public => Ok(json!({
                "kind":"accessCandidate","content":{"kind":"browser","channel":"chrome",
                "label":page.host_str().unwrap_or("Chrome"),"profileId":run.installation,
                "startUrl":public,"pageRule":{"urlPrefix":format!("{origin}/")},"allowedOrigins":[origin]}
            })),
            Some("openAccess") => {
                if !op["requestedUrl"].as_str().is_none_or(|url| url == public)
                    || !applies(&op["binding"], run, &tab.url, &origin)
                {
                    return Err(not_allowed());
                }
                run.binding = Some(op["binding"].clone());
                Ok(json!({"kind":"accessOpened","activated":false}))
            }
            Some("targets") => {
                let Some(target) = tab.target.as_ref().filter(|_| tab.visible) else {
                    return Ok(refs(op, None));
                };
                let Some(binding) = run.binding.as_ref() else {
                    return Ok(refs(op, None));
                };
                if !op["bindings"]
                    .as_array()
                    .is_some_and(|bindings| bindings.contains(binding))
                {
                    return Ok(refs(op, None));
                }
                let target_ref = if let Some(reference) = &run.target {
                    reference.clone()
                } else {
                    let id = store::random_hex().map_err(|_| {
                        error("engineFailed", "Cannot open the selected Chrome scope.")
                    })?;
                    json!({"id":id,"bindingId":binding["bindingId"],"bindingRevision":binding["revision"],
                        "hostGeneration":host_generation,"engine":"chrome","engineGeneration":host_generation,
                        "browser":{"profileId":run.installation,"contextId":run.connection,"pageId":target,
                            "navigationGeneration":0},"capabilities":super::scroll::capabilities(can_scroll)})
                };
                run.target = Some(target_ref.clone());
                Ok(refs(op, Some(target_ref)))
            }
            Some("release") if run.target.as_ref() == Some(&op["targetRef"]) => {
                run.tab = None;
                run.binding = None;
                run.target = None;
                state
                    .runs
                    .captures
                    .cancel_where(|capture| capture.run == run_id);
                Ok(json!({"kind":"released"}))
            }
            _ => Err(not_allowed()),
        }
    }

    fn observe(&self, op: &Value, envelope: &Value, stopped: &dyn Fn() -> bool) -> Reply {
        if op["include"]["screenshot"] != true
            || op.get("region").is_some()
            || op.get("surfaceRefId").is_some()
        {
            return Err(error(
                "unsupported",
                "Observe a screenshot of the selected Chrome tab.",
            ));
        }
        if !browser::screen_unlocked() {
            return Err(error("locked", "The Windows session is locked."));
        }
        let conn = store::random_hex()
            .map_err(|_| error("engineFailed", "Cannot identify the selection."))?;
        let run_id = envelope["runId"].as_str().ok_or_else(not_allowed)?;
        let proof = store::random_hex()
            .map_err(|_| error("engineFailed", "Cannot seal the selected Chrome operation."))?;
        let (sender, receiver) = oneshot::channel();
        let (tx, url, selection, record) = {
            let mut state = self.inner.lock().unwrap();
            let run = active(&mut state, envelope).ok_or_else(not_allowed)?;
            let tab = run
                .tab
                .as_ref()
                .filter(|tab| tab.visible)
                .ok_or_else(not_allowed)?;
            if run.target.as_ref() != Some(&op["targetRef"]) {
                return Err(not_allowed());
            }
            let target = tab.target.as_ref().ok_or_else(not_allowed)?;
            let deadline = super::deadline::for_selection(envelope, run.until)?;
            let selection = json!({"runId":run_id,"tabId":tab.id,"targetId":target,"url":tab.url,"proof":proof,"deadline":deadline});
            let (install, connection, url) = (
                run.installation.clone(),
                run.connection.clone(),
                tab.url.clone(),
            );
            let profile = state
                .profiles
                .get(&install)
                .filter(|p| p.paired && p.capture_supported && p.id == connection)
                .ok_or_else(unavailable)?;
            let tx = profile.tx.clone();
            let process = profile.process.clone();
            let lease = self
                .devices
                .claim(&[DeviceResource::ScreenCapture])
                .map_err(|_| error("busy", "Another screen capture is running or stopping."))?;
            let operation = envelope["operationId"]
                .as_str()
                .unwrap_or_default()
                .to_owned();
            let record = Recorded::new(&conn, &install, &operation, &proof, Kind::Capture, profile);
            state.runs.captures.insert(
                conn.clone(),
                Capture::new(
                    run_id.to_owned(),
                    operation,
                    install,
                    connection,
                    process,
                    lease,
                    sender,
                ),
            );
            (tx, url, selection, record)
        };
        let response = cdp_relay::exchange(
            &conn,
            cdp_relay::Command::Screenshot,
            receiver,
            |command| {
                let frames = [
                    json!({"v":1,"t":"cdp.open","conn":conn,"selection":selection}),
                    json!({"v":1,"t":"cdp","conn":conn,"msg":serde_json::to_string(&command)?}),
                ];
                self.inner
                    .lock()
                    .unwrap()
                    .runs
                    .captures
                    .dispatch(&conn, &tx, frames, record)
            },
            &|| stopped() || !browser::screen_unlocked() || self.relay.endpoint().is_none(),
        );
        self.stop_capture(&conn);
        let mut state = self.inner.lock().unwrap();
        if stopped()
            || active(&mut state, envelope)
                .and_then(|run| run.tab.as_ref())
                .is_none_or(|tab| !tab.visible || tab.url != url)
        {
            return Err(not_allowed());
        }
        if !browser::screen_unlocked() {
            return Err(error("locked", "The Windows session is locked."));
        }
        let frame = response.map_err(|_| {
            error(
                "targetUnavailable",
                "Chrome could not capture the authorized page.",
            )
        })?;
        let data = frame["result"]["data"].as_str().ok_or_else(|| {
            error(
                "targetUnavailable",
                "Chrome could not capture the authorized page.",
            )
        })?;
        let observed = result(op, &conn, &public_url(&url).ok_or_else(not_allowed)?, data)?;
        if let Some(run) = active(&mut state, envelope) {
            super::scroll::Observed::remember(run, &conn, &frame["result"]["document"]);
        }
        Ok(observed)
    }

    pub fn cancel(&self, run_id: &str, operation: Option<&str>) {
        let mut state = self.inner.lock().unwrap();
        state.runs.captures.cancel_where(|capture| {
            capture.run == run_id && operation.is_none_or(|id| id == capture.operation)
        });
        if operation.is_none()
            && let Some(run) = state.runs.active.remove(run_id)
            && let Some(profile) = state
                .profiles
                .get(&run.installation)
                .filter(|p| p.id == run.connection)
        {
            let _ = profile.tx.try_send(json!({"v":1,"t":"runs","runs":[]}));
        }
    }

    pub fn disconnect_all(&self) {
        let mut state = self.inner.lock().unwrap();
        state.authorization_generation = state.authorization_generation.wrapping_add(1);
        state.runs.captures.cancel_where(|_| true);
        state.runs.active.clear();
        state.runs.pending.clear();
        state.runs.tasks.clear();
        state.runs.stops.clear();
        for profile in state.profiles.values_mut() {
            profile.confirmation = None;
            let _ = profile.tx.try_send(json!({"v":1,"t":"runs","runs":[]}));
        }
    }
}

pub(super) fn active<'a>(state: &'a mut Inner, envelope: &Value) -> Option<&'a mut Run> {
    let run = state.runs.active.get_mut(envelope["runId"].as_str()?)?;
    let live = Instant::now() < run.until
        && !run.stopping
        && run.task == envelope["taskId"]
        && state
            .profiles
            .get(&run.installation)
            .is_some_and(|p| p.paired && p.id == run.connection);
    live.then_some(run)
}

fn applies(binding: &Value, run: &Run, url: &str, origin: &str) -> bool {
    let prefix = binding["pageRule"]["urlPrefix"]
        .as_str()
        .and_then(web_url)
        .filter(|prefix| prefix.origin().ascii_serialization() == origin);
    prefix.is_some_and(|prefix| url.starts_with(prefix.as_str()))
        && binding["kind"] == "browser"
        && binding["channel"] == "chrome"
        && binding["profileId"] == run.installation
        && binding["bindingId"].as_str().is_some_and(valid_id)
        && binding["allowedOrigins"]
            .as_array()
            .is_some_and(|origins| origins.iter().any(|value| value == origin))
}

fn refs(op: &Value, target: Option<Value>) -> Value {
    let id = target.as_ref().and_then(|v| v["bindingId"].as_str());
    let unavailable: Vec<_> = op["bindings"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|binding| binding["channel"] == "chrome" && binding["bindingId"].as_str() != id)
        .map(|binding| json!({"bindingId":binding["bindingId"],"error":not_allowed()}))
        .collect();
    json!({"kind":"targets","refs":target.into_iter().collect::<Vec<_>>(),"unavailable":unavailable})
}
