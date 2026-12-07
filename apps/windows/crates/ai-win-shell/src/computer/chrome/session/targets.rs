use ai_win_driver_kit::computer::admission::Envelope;
pub(super) use ai_win_driver_kit::computer::validation::{Reply, error};
use serde_json::{Value, json};
use std::time::Instant;

use super::super::super::engines::SelectedWorkerProvider;
use super::{
    Channel, Inner,
    runs::{Run, public_url, web_url},
    store, valid_id,
};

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

impl Channel {
    pub fn preview_current(&self, task_id: &str, run_id: &str, reference: &Value) -> bool {
        let mut state = self.inner.lock().unwrap();
        active_ids(&mut state, task_id, run_id).is_some_and(|r| {
            r.target.as_ref() == Some(reference)
                && r.tab.as_ref().is_some_and(|t| {
                    t.visible && t.target.as_deref() == reference["browser"]["pageId"].as_str()
                })
        })
    }

    pub fn owns_action(&self, op: &Value, envelope: &Envelope) -> bool {
        if op["kind"] != "act" {
            return false;
        }
        active(&mut self.inner.lock().unwrap(), envelope)
            .and_then(|run| run.target.as_ref())
            .is_some_and(|target| target["id"] == op["action"]["targetRefId"])
    }

    pub(in super::super::super) fn dispatch_request(
        &self,
        op: &Value,
        envelope: &Envelope,
        host_generation: u64,
        stopped: &dyn Fn() -> bool,
        worker: Option<&dyn SelectedWorkerProvider>,
    ) -> Option<Reply> {
        (handles(op) || self.owns_action(op, envelope))
            .then(|| self.request(op, envelope, host_generation, stopped, worker))
    }

    pub(in super::super::super) fn request(
        &self,
        op: &Value,
        envelope: &Envelope,
        host_generation: u64,
        stopped: &dyn Fn() -> bool,
        worker: Option<&dyn SelectedWorkerProvider>,
    ) -> Reply {
        let run_id = envelope.run_id.as_str();
        if stopped() {
            return Err(error(
                "cancelled",
                "The selected Chrome request was cancelled.",
            ));
        }
        if op["kind"] == "observe" {
            return self.observe(op, envelope, stopped, worker);
        }
        if op["kind"] == "act" {
            return self.scroll(op, envelope, stopped, worker);
        }
        let mut state = self.inner.lock().unwrap();
        let can_scroll = state
            .runs
            .active
            .get(run_id)
            .and_then(|run| state.profiles.get(&run.installation))
            .is_some_and(|profile| profile.selected_capture);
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

    pub fn cancel(&self, run_id: &str, operation: Option<&str>) {
        let mut state = self.inner.lock().unwrap();
        state.runs.captures.cancel_where(|capture| {
            capture.run == run_id && operation.is_none_or(|id| id == capture.operation)
        });
        if operation.is_none() {
            state.runs.revoke_device_run(run_id);
            self.publish_asks(&mut state);
        }
    }

    pub fn disconnect_all(&self) {
        let mut state = self.inner.lock().unwrap();
        state.authorization_generation = state.authorization_generation.wrapping_add(1);
        state.runs.captures.cancel_where(|_| true);
        state.runs.active.clear();
        state.runs.stops.clear();
        for profile in state.profiles.values_mut() {
            profile.confirmation = None;
        }
        self.publish_asks(&mut state);
    }
}

pub(super) fn active<'a>(state: &'a mut Inner, envelope: &Envelope) -> Option<&'a mut Run> {
    active_ids(state, &envelope.task_id, &envelope.run_id)
}

fn active_ids<'a>(state: &'a mut Inner, task_id: &str, run_id: &str) -> Option<&'a mut Run> {
    let run = state.runs.active.get_mut(run_id)?;
    let live = Instant::now() < run.until
        && !run.stopping
        && run.task == task_id
        && state.profiles.get(&run.installation).is_some_and(|p| {
            p.paired
                && p.id == run.connection
                && !p.process.has_exited()
                && state
                    .store
                    .as_ref()
                    .is_some_and(|store| store.trusted(&p.publisher))
        });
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
