use ai_win_chrome_host::k2::K2OutboundFrame;
use std::{
    io,
    time::{Duration, Instant},
};

use super::{
    Channel, Prompt,
    identity::{self, BrowserIdentity},
    send,
};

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
        let store = state.store.as_ref().ok_or_else(identity::denied)?;
        if store.permits_pairing(browser) {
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

    pub fn trust_selected_browser(&self, browser: &BrowserIdentity) -> io::Result<()> {
        self.verify_publisher(browser)?;
        let mut state = self.inner.lock().unwrap();
        state
            .store
            .as_mut()
            .ok_or_else(identity::denied)?
            .trust_selected(browser)?;
        state.revoke_stale_publishers();
        Ok(())
    }

    pub fn trusted_browser(&self, browser: &BrowserIdentity) -> bool {
        self.inner
            .lock()
            .unwrap()
            .store
            .as_ref()
            .is_some_and(|store| store.trusted(browser))
    }

    pub fn link_current(&self, link: &super::Link) -> bool {
        let state = self.inner.lock().unwrap();
        state
            .profiles
            .get(&link.install)
            .is_some_and(|profile| profile.id == link.id && state.permits_pairing(profile))
    }

    pub fn awaits_receipt(&self, link: &super::Link) -> bool {
        self.inner
            .lock()
            .unwrap()
            .runs
            .captures
            .awaits_link(&link.id)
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
        state.revoke_stale_publishers();
        drop(state);
        (self.wake)();
        Ok(())
    }
}

impl super::Inner {
    pub(super) fn permits_pairing(&self, profile: &super::Profile) -> bool {
        !profile.process.has_exited()
            && self
                .store
                .as_ref()
                .is_some_and(|store| store.permits_pairing(&profile.publisher))
    }

    pub(super) fn revoke_stale_publishers(&mut self) {
        let mut changed = Vec::new();
        for (install, profile) in &mut self.profiles {
            if self
                .store
                .as_ref()
                .is_none_or(|store| !store.permits_pairing(&profile.publisher))
                && (profile.paired || profile.confirmation.is_some())
            {
                profile.paired = false;
                profile.confirmation = None;
                let _ = send(profile, K2OutboundFrame::Unpaired);
                changed.push(install.clone());
            }
        }
        for install in changed {
            self.runs.remove_install(&install);
        }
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
