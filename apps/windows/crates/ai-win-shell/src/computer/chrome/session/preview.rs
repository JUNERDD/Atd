use serde_json::Value;
use std::{
    sync::{Arc, Weak},
    time::Instant,
};

use super::{Channel, Inner, identity::HeldProcess, runs::Run};

struct Preview {
    task: String,
    run: String,
    installation: String,
    connection: String,
    reference: Value,
    tab: u64,
    url: String,
    observation: String,
    document: String,
    authorization: u64,
    control: u64,
    until: Instant,
    process: Weak<HeldProcess>,
}

impl Channel {
    pub fn preview_guard(
        self: &Arc<Self>,
        env: &Value,
        reference: &Value,
    ) -> Option<Arc<dyn Fn() -> bool + Send + Sync>> {
        let endpoint = self.relay.endpoint()?;
        let state = self.inner.try_lock().ok()?;
        let task = env["taskId"].as_str()?;
        let id = env["runId"].as_str()?;
        let observation = env["observationRefId"].as_str()?;
        let run = state.runs.active.get(id)?;
        let tab = run.tab.as_ref()?;
        let seen = run.observations.back()?.preview();
        let control = state.runs.asks.control_generation()?;
        let profile = state.profiles.get(&run.installation)?;
        if run.endpoint != endpoint
            || seen.0 != observation
            || reference["engine"] != "chrome"
            || reference["browser"]["profileId"] != run.installation
            || reference["browser"]["contextId"] != run.connection
        {
            return None;
        }
        let preview = Preview {
            task: task.to_owned(),
            run: id.to_owned(),
            installation: run.installation.clone(),
            connection: run.connection.clone(),
            reference: reference.clone(),
            tab: tab.id,
            url: tab.url.clone(),
            observation: observation.to_owned(),
            document: seen.1.to_owned(),
            authorization: state.authorization_generation,
            control,
            until: run.until.min(seen.2),
            process: Arc::downgrade(&profile.process),
        };
        if !preview.current(&state) {
            return None;
        }
        let channel = Arc::downgrade(self);
        Some(Arc::new(move || {
            channel.upgrade().is_some_and(|channel| {
                channel
                    .inner
                    .try_lock()
                    .is_ok_and(|state| preview.current(&state))
            })
        }))
    }
}

impl Preview {
    fn current(&self, state: &Inner) -> bool {
        if Instant::now() >= self.until
            || self.authorization != state.authorization_generation
            || state.runs.asks.control_generation() != Some(self.control)
            || !state.runs.captures.allows_page()
        {
            return false;
        }
        state
            .runs
            .active
            .get(&self.run)
            .is_some_and(|run| self.matches(run))
            && state
                .profiles
                .get(&self.installation)
                .is_some_and(|profile| {
                    profile.paired
                        && profile.capture_supported
                        && profile.id == self.connection
                        && Weak::ptr_eq(&self.process, &Arc::downgrade(&profile.process))
                        && profile.process.ensure_live().is_ok()
                        && state
                            .store
                            .as_ref()
                            .is_some_and(|store| store.trusted(&profile.publisher))
                })
    }

    fn matches(&self, run: &Run) -> bool {
        run.task == self.task
            && run.auth_generation == self.authorization
            && run.installation == self.installation
            && run.connection == self.connection
            && !run.stopping
            && Instant::now() < run.until
            && run.target.as_ref() == Some(&self.reference)
            && run.binding.as_ref().is_some_and(|binding| {
                binding["bindingId"] == self.reference["bindingId"]
                    && binding["revision"] == self.reference["bindingRevision"]
            })
            && run.tab.as_ref().is_some_and(|tab| {
                tab.visible
                    && tab.id == self.tab
                    && tab.url == self.url
                    && tab.target.as_deref() == self.reference["browser"]["pageId"].as_str()
                    && tab.target.is_some()
            })
            && run.observations.back().is_some_and(|observation| {
                let (id, document, _) = observation.preview();
                id == self.observation && document == self.document
            })
    }
}

#[cfg(test)]
mod tests;
