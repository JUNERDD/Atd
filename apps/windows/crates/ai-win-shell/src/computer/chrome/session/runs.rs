use ai_win_relay::Endpoint;
use serde_json::Value;
use std::{
    collections::{BTreeMap, VecDeque},
    io,
    sync::Arc,
    time::{Duration, Instant},
};
use url::Url;

use super::{
    Channel, Link, send,
    stops::{StopIntent, StopProof},
    valid_id,
};
use super::{
    asks::{Ask, ask_failed},
    captures::Captures,
};

pub(super) const AUTHORIZATION: Duration = Duration::from_secs(240);

#[derive(Default)]
pub(super) struct Runs {
    pub tasks: BTreeMap<String, String>,
    pub active: BTreeMap<String, Run>,
    pub pending: BTreeMap<String, String>,
    pub captures: Captures,
    pub stops: BTreeMap<String, StopIntent>,
}

pub(super) struct Run {
    pub installation: String,
    pub connection: String,
    pub task: String,
    pub endpoint: Endpoint,
    pub auth_generation: u64,
    pub tab: Option<Tab>,
    pub until: Instant,
    pub binding: Option<Value>,
    pub target: Option<Value>,
    pub observations: VecDeque<super::scroll::Observed>,
    pub stopping: bool,
}

pub(super) struct Tab {
    pub id: u64,
    pub url: String,
    pub target: Option<String>,
    pub visible: bool,
}

impl Runs {
    pub fn remove_install(&mut self, installation: &str) {
        self.pending.remove(installation);
        self.stops
            .retain(|_, intent| intent.proof.install != installation);
        self.tasks.remove(installation);
        self.active
            .retain(|_, run| run.installation != installation);
        self.captures
            .cancel_where(|capture| capture.install == installation);
    }
}

impl Channel {
    pub(super) fn receive_run(self: &Arc<Self>, link: &Link, frame: Value) -> io::Result<()> {
        let mut state = self.inner.lock().unwrap();
        let Some(profile) = state
            .profiles
            .get(&link.install)
            .filter(|profile| profile.id == link.id && profile.paired)
        else {
            return Ok(());
        };
        let kind = frame["t"].as_str().unwrap_or_default();
        if kind == "ask" {
            let Some(request) = frame["requestId"].as_str().filter(|id| valid_id(id)) else {
                return Ok(());
            };
            let endpoint = self.relay.endpoint().filter(|_| self.api.is_some());
            let pending = state.runs.pending.contains_key(&link.install);
            let active = state
                .runs
                .active
                .values()
                .any(|run| run.installation == link.install && Instant::now() < run.until);
            let requested_task = frame["taskId"].as_str();
            let previous = state.runs.tasks.get(&link.install).map(String::as_str);
            if pending || active || (requested_task.is_some() && requested_task != previous) {
                return send(
                    profile,
                    ask_failed(
                        request,
                        if endpoint.is_some() {
                            "failed"
                        } else {
                            "serviceUnavailable"
                        },
                    ),
                );
            }
            let Some(endpoint) = endpoint else {
                return send(profile, ask_failed(request, "serviceUnavailable"));
            };
            let Some(ask) = Ask::parse(&frame, &link.install, profile.capture_supported) else {
                return send(profile, ask_failed(request, "failed"));
            };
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
            std::thread::spawn(move || channel.submit(link, ask, endpoint));
            return Ok(());
        }
        let run_id = frame["runId"].as_str().filter(|id| valid_id(id));
        let run = state.runs.active.iter_mut().find(|(id, run)| {
            run.connection == link.id
                && Instant::now() < run.until
                && (run_id == Some(id.as_str()) || (kind == "tab.released" && run_id.is_none()))
        });
        let Some((run_id, run)) = run else {
            return Ok(());
        };
        let approved = run.binding.is_some();
        let may_stop = if kind == "run.stop" {
            frame["taskId"] == run.task
        } else if let Some(tab) = run.tab.as_mut().filter(|tab| frame["tabId"] == tab.id) {
            match kind {
                "tab.handed" => {
                    let target = frame["targetId"].as_str().filter(|id| valid_id(id));
                    if tab.target.is_some() && tab.target.as_deref() != target {
                        run.tab = None;
                    } else {
                        tab.target = target.map(str::to_owned);
                    }
                    false
                }
                "tab.state" => {
                    let visible = frame["active"] == true && frame["focused"] == true;
                    if frame["url"] != tab.url || (approved && tab.visible && !visible) {
                        run.tab = None;
                    } else if let Some(target) = &tab.target {
                        if frame["targetId"].as_str() == Some(target) {
                            tab.visible = visible;
                        } else if frame.get("targetId").is_some() {
                            run.tab = None;
                        }
                    }
                    false
                }
                "run.hold" | "tab.released" => {
                    run.tab = None;
                    frame["reason"] == "canceledByUser"
                }
                _ => false,
            }
        } else {
            false
        };
        let revoke = run.tab.as_ref().is_none_or(|tab| !tab.visible);
        let run_id = run_id.clone();
        let stop = (may_stop && !run.stopping).then(|| {
            run.stopping = true;
            run.tab = None;
            StopProof::new(&run_id, run)
        });
        if revoke || stop.is_some() {
            state
                .runs
                .captures
                .cancel_where(|capture| capture.run == run_id);
        }
        if let Some(proof) = stop {
            state
                .runs
                .stops
                .entry(run_id)
                .or_insert_with(|| StopIntent::new(proof));
            drop(state);
            self.retry_stops();
        }
        Ok(())
    }

    pub fn expire(&self) {
        let expired = self
            .inner
            .lock()
            .unwrap()
            .runs
            .active
            .iter()
            .filter(|(_, run)| Instant::now() >= run.until)
            .map(|(id, _)| id.clone())
            .collect::<Vec<_>>();
        for run in expired {
            self.cancel(&run, None);
        }
    }
}

pub(super) fn web_url(value: &str) -> Option<Url> {
    if value.is_empty() || value.len() > 2048 {
        return None;
    }
    let url = Url::parse(value).ok()?;
    (matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
        && url.host().is_some())
    .then_some(url)
}

pub(super) fn public_url(value: &str) -> Option<String> {
    let mut url = web_url(value)?;
    url.set_query(None);
    url.set_fragment(None);
    Some(url.into())
}
