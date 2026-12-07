use super::{
    Owner, Pending, State, actions, addon_installs,
    authorization::Authorization,
    error, managed_chrome,
    observation::page_snapshot,
    opening_required,
    operations::{Target, checked, stale},
    scope::{Scope, checked_url},
    worker_process::{Tool, Worker},
};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

impl Owner {
    pub(super) fn prepare(&self, target: &Value) -> Result<Value, Value> {
        addon_installs::installed(&self.api, &self.data)
            .map_err(|reason| error("targetUnavailable", &reason))?;
        if !managed_chrome::browser_installed() {
            return Err(error(
                "targetUnavailable",
                "A supported signed browser is required",
            ));
        }
        let url = target["url"]
            .as_str()
            .and_then(checked_url)
            .ok_or_else(|| {
                error(
                    "unsupported",
                    "The browser address is outside a supported website scope",
                )
            })?;
        let origin = url.origin().ascii_serialization();
        let label = url
            .host_str()
            .unwrap_or("Website")
            .chars()
            .take(120)
            .collect::<String>();
        let id = managed_chrome::new_id()
            .map_err(|_| error("engineFailed", "The browser profile ID is unavailable"))?;
        let scope = Scope::prepared(&label, id, url.as_str(), &json!([origin]))
            .ok_or_else(|| error("unsupported", "The website scope is invalid"))?;
        Ok(json!({"kind":"accessCandidate","content":scope.content()}))
    }

    pub(super) fn open(
        &self,
        state: &mut State,
        op: &Value,
        envelope: &Value,
        operation: &str,
        stopped: &dyn Fn() -> bool,
    ) -> Result<Value, Value> {
        let binding = &op["binding"];
        let scope = Scope::binding(binding)
            .ok_or_else(|| error("unsupported", "Invalid browser binding"))?;
        let auth = Authorization::read(binding, scope.clone(), envelope).ok_or_else(stale)?;
        let run = auth.run.as_str();
        let id = auth.binding.as_str();
        if op["persistent"] == true {
            auth.saved(&self.api)?;
        } else {
            if state.temporary.len() >= 64
                && !state
                    .temporary
                    .contains_key(&(auth.run.clone(), auth.binding.clone()))
            {
                return Err(error(
                    "targetUnavailable",
                    "Too many temporary browser authorizations are active",
                ));
            }
            state
                .temporary
                .insert((auth.run.clone(), auth.binding.clone()), auth.clone());
        }
        if state
            .browsers
            .get(&scope.profile)
            .is_some_and(|session| session.browser.live())
        {
            let session = state
                .browsers
                .get_mut(&scope.profile)
                .ok_or_else(opening_required)?;
            if session.run.as_deref().is_some_and(|owner| owner != run) {
                return Err(error(
                    "targetUnavailable",
                    "The temporary profile belongs to another run",
                ));
            }
            self.with_worker(session, stopped, |worker, stopped| {
                if find_page(worker, &scope, operation, stopped)?.is_none() {
                    let raw = worker.call(Tool::OpenPage, json!({
                        "url":scope.start.as_str(),"allowedOrigins":scope.origins,"operationId":operation,
                    }), stopped).map_err(|failure| error("engineFailed", failure.message))?;
                    checked(&raw)?;
                    if raw["url"].as_str().and_then(checked_url).is_none_or(|url| !scope.matches(&url)) {
                        return Err(error("targetChanged", "The browser opened outside the approved page scope"));
                    }
                }
                Ok(())
            })?;
            state.pending.remove(id);
            return Ok(json!({"kind":"accessOpened","activated":false}));
        }
        state.browsers.remove(&scope.profile);
        state
            .pending
            .retain(|_, value| value.added.elapsed() < Duration::from_secs(180));
        if state.pending.len() >= 64 && !state.pending.contains_key(id) {
            return Err(error(
                "targetUnavailable",
                "Too many browser profiles are awaiting access",
            ));
        }
        state.pending.insert(
            id.into(),
            Pending {
                scope,
                run: run.into(),
                persistent: op["persistent"] == true,
                added: Instant::now(),
            },
        );
        Err(opening_required())
    }

    pub(super) fn target(
        &self,
        state: &mut State,
        binding: &Value,
        envelope: &Value,
        operation: &str,
        host_generation: u64,
        stopped: &dyn Fn() -> bool,
    ) -> Result<Value, Value> {
        let scope = Scope::binding(binding)
            .ok_or_else(|| error("unsupported", "Invalid browser binding"))?;
        let auth = Authorization::read(binding, scope.clone(), envelope).ok_or_else(stale)?;
        auth.current(&self.api, state)?;
        let run = auth.run.as_str();
        let session = state
            .browsers
            .get_mut(&scope.profile)
            .ok_or_else(opening_required)?;
        if session.run.as_deref().is_some_and(|owner| owner != run) {
            return Err(error(
                "targetUnavailable",
                "The temporary profile belongs to another run",
            ));
        }
        let (page, generation, document) =
            self.with_worker(session, stopped, |worker, stopped| {
                let page =
                    find_page(worker, &scope, operation, stopped)?.ok_or_else(opening_required)?;
                let raw = page_snapshot(worker, &scope, &page, operation, stopped)?;
                Ok((page, worker.instance, raw["navigationGeneration"].clone()))
            })?;
        let id = managed_chrome::new_id()
            .map_err(|_| error("engineFailed", "The browser reference ID is unavailable"))?;
        let reference = json!({
            "id":id, "bindingId":binding["bindingId"], "bindingRevision":binding["revision"],
            "hostGeneration":host_generation, "engine":"playwright", "engineGeneration":generation,
            "browser":{"profileId":scope.profile,"contextId":format!("w-{:x}",session.browser.generation()),
               "pageId":page,"navigationGeneration":document},
            "capabilities":actions::capabilities()
        });
        state.targets.retain(|_, target| {
            target.auth.run != run || target.reference["bindingId"] != binding["bindingId"]
        });
        if state.targets.len() >= 128 {
            return Err(error(
                "targetUnavailable",
                "The browser has too many active targets",
            ));
        }
        state.targets.insert(
            id,
            Target {
                auth,
                reference: reference.clone(),
                page,
                worker_generation: generation,
                observation: None,
            },
        );
        Ok(reference)
    }
}

fn find_page(
    worker: &mut Worker,
    scope: &Scope,
    operation: &str,
    stopped: &dyn Fn() -> bool,
) -> Result<Option<String>, Value> {
    let raw = worker
        .call(Tool::ListPages, json!({"operationId":operation}), stopped)
        .map_err(|failure| error("engineFailed", failure.message))?;
    checked(&raw)?;
    let pages = raw["pages"]
        .as_array()
        .ok_or_else(|| error("engineFailed", "The browser page listing was invalid"))?;
    Ok(pages
        .iter()
        .filter(|page| page["openerId"].is_null())
        .find(|page| {
            page["url"]
                .as_str()
                .and_then(checked_url)
                .is_some_and(|url| scope.matches(&url))
                && page["pageId"].as_str().is_some_and(valid_page_id)
        })
        .and_then(|page| page["pageId"].as_str().map(str::to_owned)))
}

fn valid_page_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
}
