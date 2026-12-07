use super::{Channel, Inner, Link, Prompt, identity, pairing::pair_prompt};
use serde_json::Value;
use std::{io, sync::Arc, time::Instant};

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
                let requested = frame["taskId"].as_str();
                let endpoint = self.relay.endpoint();
                let known = requested.filter(|task| {
                    endpoint
                        .as_ref()
                        .is_some_and(|ep| runs.asks.shows_task(&link.install, task, profile, ep))
                });
                Some(known.map_or(Prompt::App, |task| Prompt::OpenTask(task.to_owned())))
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
}
