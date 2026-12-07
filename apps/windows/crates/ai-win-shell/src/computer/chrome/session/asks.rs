use ai_win_relay::Endpoint;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{io, sync::Arc, time::Instant};

use super::{
    Channel, Link,
    ask_view::{Asked, Owner},
    hello, now,
    runs::{AUTHORIZATION, Run, Tab, public_url},
    send,
    stops::request,
    valid_id,
};

impl Channel {
    pub(super) fn receive_ask(self: &Arc<Self>, link: &Link, frame: &Value) -> io::Result<()> {
        let Some(request_id) = frame["requestId"].as_str().filter(|id| valid_id(id)) else {
            return Ok(());
        };
        let mut state = self.inner.lock().unwrap();
        let Some(profile) = state.profiles.get(&link.install).filter(|profile| {
            profile.id == link.id && profile.paired && state.permits_pairing(profile)
        }) else {
            return Ok(());
        };
        let Some(endpoint) = self.relay.endpoint().filter(|_| self.api.is_some()) else {
            return send(profile, ask_failed(request_id, "serviceUnavailable"));
        };
        if let Some(prior) = state
            .runs
            .asks
            .request(&link.install, request_id, profile, &endpoint)
        {
            return send(profile, prior.acceptance());
        }
        let task = frame["taskId"].as_str();
        if state.runs.pending.contains_key(&link.install)
            || !state
                .runs
                .asks
                .may_submit(&link.install, task, profile, &endpoint)
        {
            return send(profile, ask_failed(request_id, "failed"));
        }
        if frame["url"].as_str().is_some_and(|url| !url.is_empty())
            && !state.runs.captures.allows_page()
        {
            return send(profile, ask_failed(request_id, "failed"));
        }
        let Some(ask) = Ask::parse(frame, &link.install, profile.capture_supported) else {
            return send(profile, ask_failed(request_id, "failed"));
        };
        let owner = Owner::of(profile);
        state
            .runs
            .pending
            .insert(link.install.clone(), link.id.clone());
        drop(state);
        let channel = self.clone();
        let link = Link {
            id: link.id.clone(),
            install: link.install.clone(),
        };
        std::thread::spawn(move || channel.submit(link, ask, endpoint, owner));
        Ok(())
    }

    fn submit(&self, link: Link, ask: Ask, endpoint: Endpoint, owner: Owner) {
        {
            let mut state = self.inner.lock().unwrap();
            if state.runs.pending.get(&link.install) != Some(&link.id) {
                return;
            }
            if !state
                .profiles
                .get(&link.install)
                .is_some_and(|p| p.id == link.id && owner.matches(p) && state.permits_pairing(p))
                || self.relay.endpoint().as_ref() != Some(&endpoint)
            {
                state.runs.pending.remove(&link.install);
                return;
            }
        }
        let result = self
            .api
            .as_ref()
            .and_then(|api| request(api, &endpoint, "/v1/tasks", &ask.body).ok());
        let mut state = self.inner.lock().unwrap();
        if state.runs.pending.get(&link.install) != Some(&link.id) {
            return;
        }
        state.runs.pending.remove(&link.install);
        if !owner.paired_with(state.store.as_ref(), &link.install)
            || self.relay.endpoint().as_ref() != Some(&endpoint)
            || !endpoint.owner_is_current()
        {
            return;
        }

        let profile = state
            .profiles
            .get(&link.install)
            .filter(|p| owner.matches(p) && state.permits_pairing(p));
        let Some((task, run)) = result.as_ref().and_then(|result| ask.accepted_ids(result)) else {
            if let Some(profile) = profile {
                let _ = send(profile, ask_failed(&ask.id, "failed"));
            }
            return;
        };
        let row = Asked::accepted(
            task,
            run,
            &ask.id,
            ask.prompt(),
            owner.clone(),
            endpoint.clone(),
        );
        let acceptance = row.acceptance();
        if !state.runs.asks.accept(&link.install, row) {
            return;
        }
        let profile = state
            .profiles
            .get(&link.install)
            .filter(|p| owner.matches(p) && state.permits_pairing(p));
        // A transport reconnect can restore the accepted task view, but never the page grant.
        let allow_page = state.runs.captures.allows_page();
        let grant = profile.is_some_and(|profile| {
            profile.id == link.id
                && send(profile, acceptance.clone()).is_ok()
                && allow_page
                && ask.tab.as_ref().is_some_and(|tab| {
                    send(
                        profile,
                        json!({"v":1,"t":"tab.hand","runId":run,"tabId":tab.id}),
                    )
                    .is_ok()
                })
        });
        if let Some(profile) = profile.filter(|profile| profile.id != link.id) {
            let _ = send(profile, acceptance);
        }
        if grant {
            let auth_generation = state.authorization_generation;
            state.runs.active.insert(
                run.to_owned(),
                Run {
                    installation: link.install,
                    connection: link.id,
                    task: task.to_owned(),
                    endpoint,
                    auth_generation,
                    tab: ask.tab,
                    until: Instant::now() + AUTHORIZATION,
                    binding: None,
                    target: None,
                    observations: Default::default(),
                    stopping: false,
                },
            );
        }
        self.publish_asks(&mut state);
    }
}

pub(super) fn ask_failed(id: &str, reason: &str) -> Value {
    json!({"v":1,"t":"ask.failed","requestId":id,"reason":reason})
}

pub(super) struct Ask {
    id: String,
    body: Value,
    tab: Option<Tab>,
}

impl Ask {
    pub(super) fn parse(frame: &Value, install: &str, capture_supported: bool) -> Option<Self> {
        let id = frame["requestId"].as_str()?.to_owned();
        let text = frame["text"].as_str()?.trim();
        if text.is_empty() || text.len() > 65_536 {
            return None;
        }
        let mut digest = Sha256::new();
        digest.update(hello::FLAVOR.as_bytes());
        digest.update([0]);
        digest.update(install.as_bytes());
        digest.update([0]);
        digest.update(id.as_bytes());
        let op = format!("{:x}", digest.finalize());
        let mut body = json!({"operationId":op,"input":{"text":text,"source":"manual",
            "capturedAt":now(),"selection":"","clipboard":"","files":[],"arguments":{},"chips":[],"folders":[]}});
        if let Some(task) = frame.get("taskId") {
            let task = task.as_str().filter(|id| valid_id(id))?;
            body["taskId"] = json!(task);
        }
        let url = frame["url"].as_str()?;
        let tab = if url.is_empty() {
            None
        } else {
            let public = public_url(url)?;
            let id = frame["tabId"].as_u64()?;
            let title = frame["title"]
                .as_str()?
                .chars()
                .take(2000)
                .collect::<String>();
            body["page"] = json!({"url":public,"title":title,"elements":[]});
            if capture_supported {
                body["computer"] = json!({"bindingIds":[],"browser":"chrome"});
                Some(Tab {
                    id,
                    url: url.to_owned(),
                    target: None,
                    visible: false,
                })
            } else {
                None
            }
        };
        Some(Self { id, body, tab })
    }

    fn prompt(&self) -> &str {
        self.body["input"]["text"].as_str().unwrap_or_default()
    }

    fn accepted_ids<'a>(&self, result: &'a Value) -> Option<(&'a str, &'a str)> {
        let task = result["taskId"].as_str().filter(|id| valid_id(id))?;
        let run = result["runId"].as_str().filter(|id| valid_id(id))?;
        // This is a new local association, never a historical operation replay.
        (result["duplicate"] == false
            && self.body["taskId"]
                .as_str()
                .is_none_or(|prior| prior == task))
        .then_some((task, run))
    }
}
