use ai_win_chrome_host::k2::K2OutboundFrame;
use serde_json::Value;
use std::{sync::Arc, time::Instant};

use super::{
    Channel, Inner, Profile,
    ask_view::{Fetch, Fetched, Owner},
    send,
};
use crate::capabilities::shell_modules::ServiceConnectionChange;

impl Channel {
    pub fn receive_activity(&self, generation: u64, snapshot: &Value) {
        let Some(endpoint) = self.relay.endpoint() else {
            return;
        };
        let mut state = self.inner.lock().unwrap();
        if self.relay.endpoint().as_ref() != Some(&endpoint) {
            return;
        }
        let ended = state
            .runs
            .asks
            .apply_activity(&endpoint, generation, snapshot);
        for run in ended {
            state.runs.revoke_device_run(&run);
        }
        self.publish_asks(&mut state);
    }

    pub fn poll_asks(self: &Arc<Self>) {
        let (Some(api), Some(endpoint)) = (&self.api, self.relay.endpoint()) else {
            return;
        };
        let mut state = self.inner.lock().unwrap();
        self.publish_asks(&mut state);
        let Inner {
            runs,
            profiles,
            store,
            ..
        } = &mut *state;
        let Some(ticket) = runs.asks.next_fetch(&endpoint, |install, owner| {
            profiles
                .get(install)
                .is_some_and(|profile| paired(owner, profile, store.as_ref()))
        }) else {
            return;
        };
        drop(state);
        let channel = self.clone();
        let api = api.clone();
        std::thread::spawn(move || {
            let data = ticket.read(&api);
            channel.finish_ask_read(ticket, data);
        });
    }

    fn finish_ask_read(&self, ticket: Fetch, data: Fetched) {
        let mut state = self.inner.lock().unwrap();
        let endpoint = self.relay.endpoint();
        let allowed = endpoint.as_ref().is_some_and(|ep| {
            ep.owner_is_current()
                && state.profiles.iter().any(|(install, profile)| {
                    let owner = Owner::of(profile);
                    paired(&owner, profile, state.store.as_ref())
                        && ticket.matches(install, &owner, ep)
                })
        });
        if let Some(ended) = state.runs.asks.finish_fetch(ticket, data, allowed) {
            state.runs.revoke_device_run(&ended);
        }
        self.publish_asks(&mut state);
    }

    pub(super) fn connection_asks(&self, state: &mut Inner, change: ServiceConnectionChange) {
        let (generation, connected) = match change {
            ServiceConnectionChange::Connected(generation) => (generation, true),
            ServiceConnectionChange::Disconnected(generation) => (generation, false),
        };
        if state.runs.asks.connection(generation, connected) {
            self.publish_asks(state);
        }
    }

    pub(super) fn publish_asks(&self, state: &mut Inner) {
        let endpoint = self.relay.endpoint();
        let Inner {
            runs,
            profiles,
            store,
            ..
        } = state;
        for (install, profile) in profiles.iter().filter(|(_, profile)| {
            profile.paired
                && !profile.process.has_exited()
                && store
                    .as_ref()
                    .is_some_and(|store| store.trusted(&profile.publisher))
        }) {
            let views = runs.asks.views(install, profile, endpoint.as_ref(), |id| {
                runs.active
                    .get(id)
                    .filter(|run| run.connection == profile.id && Instant::now() < run.until)
                    .and_then(|run| run.tab.as_ref().map(|tab| tab.id))
            });
            if runs.asks.changed(install, &profile.id, &views)
                && send(
                    profile,
                    K2OutboundFrame::Runs {
                        runs: views.clone(),
                    },
                )
                .is_ok()
            {
                runs.asks.delivered(install, profile.id.clone(), views);
            }
        }
    }
}

fn paired(owner: &Owner, profile: &Profile, store: Option<&super::Store>) -> bool {
    owner.matches(profile)
        && !profile.process.has_exited()
        && store.is_some_and(|store| store.trusted(&profile.publisher))
}
