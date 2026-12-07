use super::{Channel, Inner, Link, Prompt, identity, pairing::pair_prompt, valid_id};
use ai_win_chrome_host::k2::K2InboundFrame;
use ai_win_relay::Endpoint;
use serde_json::Value;
use std::{
    io,
    sync::Arc,
    time::{Duration, Instant},
};

const OPEN_WINDOW: Duration = Duration::from_secs(30);

#[derive(Debug)]
pub struct OpenTaskProof {
    pub task: String,
    install: String,
    connection: String,
    endpoint: Endpoint,
    generation: u64,
    until: Instant,
}

impl OpenTaskProof {
    fn new(task: &str, link: &Link, endpoint: Endpoint, generation: u64) -> Self {
        Self {
            task: task.to_owned(),
            install: link.install.clone(),
            connection: link.id.clone(),
            endpoint,
            generation,
            until: Instant::now() + OPEN_WINDOW,
        }
    }
}

impl Channel {
    pub fn receive(self: &Arc<Self>, link: &Link, frame: K2InboundFrame) -> io::Result<()> {
        if matches!(
            frame,
            K2InboundFrame::Cdp { .. } | K2InboundFrame::CdpSettled { .. }
        ) {
            self.capture_frame(link, frame);
            return Ok(());
        }
        if matches!(
            frame,
            K2InboundFrame::Ask(_)
                | K2InboundFrame::TabHanded { .. }
                | K2InboundFrame::TabState(_)
                | K2InboundFrame::RunHold { .. }
                | K2InboundFrame::TabReleased { .. }
                | K2InboundFrame::RunStop { .. }
                | K2InboundFrame::RunDismiss { .. }
        ) {
            return self.receive_run(link, frame);
        }
        let mut state = self.inner.lock().unwrap();
        if state
            .profiles
            .get(&link.install)
            .is_none_or(|p| !state.permits_pairing(p))
        {
            return Err(identity::denied());
        }
        let cooling = state.cooldown.is_some_and(|until| Instant::now() < until);
        let generation = state.authorization_generation;
        let Inner {
            profiles,
            runs,
            prompts,
            ..
        } = &mut *state;
        let Some(profile) = profiles.get_mut(&link.install).filter(|p| p.id == link.id) else {
            return Err(identity::denied());
        };
        let prompt = match frame {
            K2InboundFrame::PairCancel => {
                profile.confirmation = None;
                None
            }
            K2InboundFrame::PairRequest { code } => {
                pair_prompt(profile, link, &code, cooling, self.relay.endpoint())?
            }
            K2InboundFrame::SettingsOpen if profile.paired => Some(Prompt::Settings),
            K2InboundFrame::AppOpen { task_id } if profile.paired => {
                let selected = self.relay.endpoint().and_then(|endpoint| {
                    let task = task_id.as_deref()?;
                    runs.asks
                        .shows_task(&link.install, task, profile, &endpoint)
                        .then(|| OpenTaskProof::new(task, link, endpoint, generation))
                });
                Some(selected.map_or(Prompt::App, Prompt::OpenTask))
            }
            _ => None,
        };
        if let Some(prompt) = prompt {
            if prompts.len() == 16 {
                return Err(identity::denied());
            }
            prompts.push_back(prompt);
            drop(state);
            (self.wake)();
        }
        Ok(())
    }

    pub(in super::super) fn validates_open(&self, proof: &OpenTaskProof) -> bool {
        let state = self.inner.lock().unwrap();
        proof.generation == state.authorization_generation
            && Instant::now() < proof.until
            && self.relay.endpoint().as_ref() == Some(&proof.endpoint)
            && proof.endpoint.owner_is_current()
            && state.profiles.get(&proof.install).is_some_and(|profile| {
                profile.paired
                    && profile.id == proof.connection
                    && state.permits_pairing(profile)
                    && state.runs.asks.shows_task(
                        &proof.install,
                        &proof.task,
                        profile,
                        &proof.endpoint,
                    )
            })
    }

    pub(super) fn capture_frame(&self, link: &Link, frame: K2InboundFrame) {
        let mut state = self.inner.lock().unwrap();
        let Inner {
            profiles,
            runs,
            store,
            ..
        } = &mut *state;
        let Some(profile) = profiles
            .get(&link.install)
            .filter(|profile| profile.id == link.id && profile.selected_capture)
        else {
            return;
        };
        match frame {
            K2InboundFrame::CdpSettled { conn, proof } => {
                runs.captures
                    .terminal_receipt(conn.as_str(), &link.install, profile, &proof);
                drop(state);
                self.reap_captures();
                (self.wake)();
            }
            K2InboundFrame::Cdp { conn, msg } => {
                // On a reconnect only a terminal receipt can be replayed. A screenshot is delivered
                // only on the original channel and while the exact run still owns its visible tab.
                if !profile.paired
                    || profile.process.has_exited()
                    || store
                        .as_ref()
                        .is_none_or(|s| !s.trusted(&profile.publisher))
                {
                    return;
                }
                let id = conn.as_str();
                let Some((run_id, scroll)) = runs.captures.matching_live(id, link, profile) else {
                    return;
                };
                let visible = runs.active.get(run_id).is_some_and(|run| {
                    run.connection == link.id && run.tab.as_ref().is_some_and(|tab| tab.visible)
                });
                let Some((response, completed)) = parse_cdp_reply(&msg, scroll) else {
                    return;
                };
                runs.captures.deliver(id, visible, response, completed);
            }
            _ => {}
        }
    }
}

fn parse_cdp_reply(msg: &str, scroll: bool) -> Option<(Value, bool)> {
    let response = serde_json::from_str::<Value>(msg)
        .ok()
        .filter(|response| response["id"] == 1)?;
    let completed = if scroll {
        matches!(
            response["result"]["scroll"].as_str(),
            Some("moved" | "boundary" | "refused")
        )
    } else {
        response["result"]["data"].as_str().is_some()
            && response["result"]["document"]
                .as_str()
                .is_some_and(|value| value.len() == 36 && valid_id(value))
    };
    Some((response, completed))
}
