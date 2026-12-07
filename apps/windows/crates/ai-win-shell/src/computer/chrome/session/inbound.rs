use super::{Channel, Inner, Link, Prompt, identity, pairing::pair_prompt};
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
    pub fn receive(self: &Arc<Self>, link: &Link, frame: Value) -> io::Result<()> {
        if matches!(frame["t"].as_str(), Some("cdp" | "cdp.settled")) {
            self.capture_frame(link, frame);
            return Ok(());
        }
        if matches!(
            frame["t"].as_str(),
            Some(
                "ask"
                    | "tab.handed"
                    | "tab.state"
                    | "run.hold"
                    | "tab.released"
                    | "run.stop"
                    | "run.dismiss"
            )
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
        let prompt = match frame["t"].as_str() {
            Some("pair.cancel") => {
                profile.confirmation = None;
                None
            }
            Some("pair.request") => {
                pair_prompt(profile, link, &frame, cooling, self.relay.endpoint())?
            }
            Some("settings.open") if profile.paired => Some(Prompt::Settings),
            Some("app.open") if profile.paired => {
                let selected = self.relay.endpoint().and_then(|endpoint| {
                    let task = frame["taskId"].as_str()?;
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
}
