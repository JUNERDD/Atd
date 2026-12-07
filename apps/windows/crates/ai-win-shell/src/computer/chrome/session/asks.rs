use ai_win_relay::Endpoint;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::time::Instant;

use super::{
    Channel, Link, now,
    runs::{AUTHORIZATION, Run, Tab, public_url},
    send,
    stops::request,
    valid_id,
};

impl Channel {
    pub(super) fn submit(&self, link: Link, ask: Ask, endpoint: Endpoint) {
        let result = self
            .api
            .as_ref()
            .and_then(|api| request(api, &endpoint, "/v1/tasks", &ask.body).ok());
        let mut state = self.inner.lock().unwrap();
        if state.runs.pending.get(&link.install) != Some(&link.id) {
            return;
        }
        state.runs.pending.remove(&link.install);
        let Some(profile) = state
            .profiles
            .get(&link.install)
            .filter(|profile| profile.paired && profile.id == link.id)
        else {
            return;
        };
        let result = result
            .as_ref()
            .and_then(|result| Some((result["taskId"].as_str()?, result["runId"].as_str()?)));
        let Some((task, run)) = result.filter(|(task, run)| valid_id(task) && valid_id(run)) else {
            let _ = send(profile, ask_failed(&ask.id, "failed"));
            return;
        };
        if send(
            profile,
            json!({"v":1,"t":"ask.accepted","requestId":ask.id,"taskId":task,"runId":run}),
        )
        .is_err()
        {
            return;
        }
        let tab_id = ask.tab.as_ref().map(|tab| tab.id);
        if let Some(id) = tab_id
            && send(
                profile,
                json!({"v":1,"t":"tab.hand","runId":run,"tabId":id}),
            )
            .is_err()
        {
            return;
        }
        let tabs: Vec<_> = tab_id.into_iter().collect();
        let _ = send(
            profile,
            json!({"v":1,"t":"runs","runs":[{"taskId":task,"runId":run,
            "title":"Atd for Chrome","status":"working","tabs":tabs,"requests":[],"fromExtension":true}]}),
        );
        state
            .runs
            .active
            .retain(|_, run| run.installation != link.install);
        state
            .runs
            .tasks
            .insert(link.install.clone(), task.to_owned());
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
        digest.update(install.as_bytes());
        digest.update([0]);
        digest.update(id.as_bytes());
        let op = format!("{:x}", digest.finalize());
        let mut body = json!({"operationId":op,"input":{"text":text,"source":"manual",
            "capturedAt":now(),"selection":"","clipboard":"","files":[],"arguments":{},"chips":[],"folders":[]}});
        if let Some(task) = frame["taskId"].as_str().filter(|task| valid_id(task)) {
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
}
