use serde_json::json;
use std::{
    io,
    time::{Duration, Instant},
};

use super::super::BrowserIdentity;
use super::{Channel, Prompt, identity, send};

pub const REVERIFY: &str = "The verified browser certificate changed. In Atd, go to Settings → Computer use → Atd for Chrome and choose Refresh to review it.";

#[derive(Clone, Debug)]
pub struct Renewal {
    pub browser: BrowserIdentity,
    pub prior: String,
    until: Instant,
}

impl Channel {
    pub fn verify_publisher(&self, browser: &BrowserIdentity) -> io::Result<()> {
        let mut state = self.inner.lock().unwrap();
        let store = state.store.as_mut().ok_or_else(identity::denied)?;
        if store.verify_publisher(browser)? {
            return Ok(());
        }
        let renewal = Renewal {
            browser: browser.clone(),
            prior: store
                .publisher(browser.vendor)
                .ok_or_else(identity::denied)?
                .to_owned(),
            until: Instant::now() + Duration::from_secs(120),
        };
        state.renewals.insert(browser.vendor, renewal);
        Err(io::Error::new(io::ErrorKind::PermissionDenied, REVERIFY))
    }

    pub fn queue_renewal(&self) {
        let mut state = self.inner.lock().unwrap();
        state
            .renewals
            .retain(|_, renewal| Instant::now() < renewal.until);
        let Some(renewal) = state.renewals.values().next().cloned() else {
            return;
        };
        if state.prompts.len() < 16 && !state.prompts.iter().any(|prompt|
            matches!(prompt, Prompt::Renew(pending) if pending.browser.vendor == renewal.browser.vendor)) {
            state.prompts.push_back(Prompt::Renew(renewal));
            drop(state);
            (self.wake)();
        }
    }

    pub fn renewal_alive(&self, renewal: &Renewal) -> bool {
        let state = self.inner.lock().unwrap();
        current(&state, renewal)
    }

    pub fn confirm_renewal(&self, renewal: &Renewal) -> io::Result<()> {
        let mut state = self.inner.lock().unwrap();
        if !current(&state, renewal) {
            return Err(identity::denied());
        }
        state
            .store
            .as_mut()
            .ok_or_else(identity::denied)?
            .rotate(&renewal.browser, &renewal.prior)?;
        state.renewals.remove(renewal.browser.vendor);
        let mut changed = Vec::new();
        for (id, profile) in &mut state.profiles {
            if profile.browser == renewal.browser.label {
                profile.paired = false;
                profile.confirmation = None;
                let _ = send(profile, json!({"v":1,"t":"unpaired"}));
                changed.push(id.clone());
            }
        }
        for install in changed {
            state.runs.remove_install(&install);
        }
        drop(state);
        (self.wake)();
        Ok(())
    }
}

fn current(state: &super::Inner, renewal: &Renewal) -> bool {
    state
        .renewals
        .get(renewal.browser.vendor)
        .is_some_and(|latest| {
            Instant::now() < renewal.until
                && latest.prior == renewal.prior
                && latest.browser.fingerprint == renewal.browser.fingerprint
        })
}
