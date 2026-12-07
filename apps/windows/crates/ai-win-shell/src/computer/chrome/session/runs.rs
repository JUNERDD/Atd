use ai_win_chrome_host::k2::{K2InboundFrame, TabReleaseReason};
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
    Channel, Link,
    stops::{StopIntent, StopProof},
    valid_id,
};
use super::{ask_view::Asks, captures::Captures};

pub(super) const AUTHORIZATION: Duration = Duration::from_secs(240);

#[derive(Default)]
pub(super) struct Runs {
    pub asks: Asks,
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
        self.asks.forget(installation);
        self.close_link(installation);
    }

    pub fn close_link(&mut self, installation: &str) {
        self.active
            .retain(|_, run| run.installation != installation);
        self.stops
            .retain(|_, intent| intent.proof.install != installation);
        self.captures
            .cancel_where(|capture| capture.install == installation);
    }

    pub fn revoke_device_run(&mut self, id: &str) {
        self.active.remove(id);
        self.captures.cancel_where(|capture| capture.run == id);
    }
}

impl Channel {
    pub(super) fn receive_run(
        self: &Arc<Self>,
        link: &Link,
        frame: K2InboundFrame,
    ) -> io::Result<()> {
        let mut state = self.inner.lock().unwrap();
        let Some(profile) = state.profiles.get(&link.install).filter(|profile| {
            profile.id == link.id && profile.paired && state.permits_pairing(profile)
        }) else {
            return Ok(());
        };
        if let K2InboundFrame::Ask(ask) = frame {
            drop(state);
            return self.receive_ask(link, &ask);
        }
        match frame {
            K2InboundFrame::RunDismiss { task_id, run_id } => {
                let endpoint = self.relay.endpoint();
                if endpoint.as_ref().is_some_and(|ep| {
                    state
                        .runs
                        .asks
                        .run(&link.install, &run_id, profile, ep)
                        .is_some_and(|row| row.task == task_id)
                }) {
                    let owner = super::ask_view::Owner::of(profile);
                    state
                        .runs
                        .asks
                        .dismiss(&link.install, &task_id, &run_id, &owner);
                    self.publish_asks(&mut state);
                }
                Ok(())
            }
            K2InboundFrame::RunStop { task_id, run_id } => {
                if let Some(ep) = self.relay.endpoint()
                    && state
                        .runs
                        .asks
                        .run(&link.install, &run_id, profile, &ep)
                        .is_some_and(|row| row.task == task_id && !row.terminal())
                {
                    let proof =
                        StopProof::new(&task_id, &run_id, link, ep, state.authorization_generation);
                    state.runs.revoke_device_run(&run_id);
                    state
                        .runs
                        .stops
                        .entry(run_id)
                        .or_insert_with(|| StopIntent::new(proof));
                    self.publish_asks(&mut state);
                    drop(state);
                    self.retry_stops();
                }
                Ok(())
            }
            other => {
                let (run_id, tab_id, is_released) = match &other {
                    K2InboundFrame::TabHanded { run_id, tab_id, .. }
                    | K2InboundFrame::RunHold { run_id, tab_id, .. } => {
                        (valid_id(run_id).then_some(run_id.as_str()), *tab_id, false)
                    }
                    K2InboundFrame::TabState(tab_state) => (
                        tab_state.run_id.as_deref().filter(|id| valid_id(id)),
                        tab_state.tab_id,
                        false,
                    ),
                    K2InboundFrame::TabReleased { tab_id, .. } => (None, *tab_id, true),
                    _ => return Ok(()),
                };
                let run = state.runs.active.iter_mut().find(|(id, run)| {
                    run.connection == link.id
                        && Instant::now() < run.until
                        && (run_id == Some(id.as_str()) || (is_released && run_id.is_none()))
                });
                let Some((run_id, run)) = run else {
                    return Ok(());
                };
                let approved = run.binding.is_some();
                let may_stop = if let Some(tab) = run.tab.as_mut().filter(|tab| tab.id == tab_id) {
                    match other {
                        K2InboundFrame::TabHanded { target_id, .. } => {
                            let target = valid_id(&target_id).then_some(target_id.as_str());
                            if tab.target.is_some() && tab.target.as_deref() != target {
                                run.tab = None;
                            } else {
                                tab.target = target.map(str::to_owned);
                            }
                            false
                        }
                        K2InboundFrame::TabState(tab_state) => {
                            let visible = tab_state.active && tab_state.focused;
                            if tab_state.url != tab.url || (approved && tab.visible && !visible) {
                                run.tab = None;
                            } else if let Some(target) = &tab.target {
                                if tab_state.target_id.as_deref() == Some(target.as_str()) {
                                    tab.visible = visible;
                                } else if tab_state.target_id.is_some() {
                                    run.tab = None;
                                }
                            }
                            false
                        }
                        K2InboundFrame::RunHold { .. } => {
                            run.tab = None;
                            false
                        }
                        K2InboundFrame::TabReleased { reason, .. } => {
                            run.tab = None;
                            reason == TabReleaseReason::CanceledByUser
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
                    StopProof::new(
                        &run.task,
                        &run_id,
                        link,
                        run.endpoint.clone(),
                        run.auth_generation,
                    )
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
                    self.publish_asks(&mut state);
                    drop(state);
                    self.retry_stops();
                } else if revoke {
                    self.publish_asks(&mut state);
                }
                Ok(())
            }
        }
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
