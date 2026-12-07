use super::{Channel, Link, Profile, Prompt, identity, now, send};
use ai_win_chrome_host::k2::{K2OutboundFrame, K2PairState, PairState};
use ai_win_relay::Endpoint;
use std::{
    io,
    time::{Duration, Instant},
};

const PAIR_TIMEOUT: Duration = Duration::from_secs(60);

impl Channel {
    pub fn next_prompt(&self) -> Option<Prompt> {
        let mut state = self.inner.lock().unwrap();
        while let Some(prompt) = state.prompts.pop_front() {
            if let Prompt::Pair {
                install, id, code, ..
            } = &prompt
                && !state.profiles.get(install).is_some_and(|p| {
                    state.permits_pairing(p) && pending(p, id, code, self.relay.endpoint().as_ref())
                })
            {
                continue;
            }
            return Some(prompt);
        }
        None
    }

    pub fn pair_alive(&self, install: &str, id: &str, code: &str) -> bool {
        let state = self.inner.lock().unwrap();
        state.profiles.get(install).is_some_and(|p| {
            state.permits_pairing(p) && pending(p, id, code, self.relay.endpoint().as_ref())
        })
    }

    pub fn confirm(&self, install: &str, id: &str, code: &str, allowed: Option<bool>) {
        let mut state = self.inner.lock().unwrap();
        let Some(profile) = state.profiles.get(install).filter(|p| {
            state.permits_pairing(p) && pending(p, id, code, self.relay.endpoint().as_ref())
        }) else {
            return;
        };
        let browser = profile.browser;
        let publisher = profile.publisher.clone();
        let pair_state = match allowed {
            Some(true) => state
                .store
                .as_mut()
                .ok_or_else(identity::denied)
                .and_then(|store| store.pair(install, &publisher, now()))
                .map(|secret| K2PairState {
                    state: PairState::Paired,
                    code: Some(code.into()),
                    secret: Some(secret),
                    label: Some(browser.into()),
                    reason: None,
                })
                .unwrap_or_else(|_| pair_error(code, "failed")),
            Some(false) => {
                state.cooldown = Some(Instant::now() + Duration::from_secs(10));
                K2PairState {
                    state: PairState::Denied,
                    code: Some(code.into()),
                    secret: None,
                    label: None,
                    reason: None,
                }
            }
            None => pair_error(code, "busy"),
        };
        let paired = pair_state.state == PairState::Paired;
        let profile = state
            .profiles
            .get_mut(install)
            .expect("profile retained by state lock");
        profile.confirmation = None;
        profile.paired = paired;
        let _ = send(profile, K2OutboundFrame::PairState(pair_state));
        if paired {
            state.runs.remove_install(install);
        }
        state.revoke_stale_publishers();
        drop(state);
        (self.wake)();
    }
}

pub(super) fn pair_prompt(
    profile: &mut Profile,
    link: &Link,
    code: &str,
    cooling: bool,
    endpoint: Option<Endpoint>,
) -> io::Result<Option<Prompt>> {
    if code.len() != 4
        || !code
            .bytes()
            .all(|byte| b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789".contains(&byte))
    {
        return Ok(None);
    }
    if profile.paired {
        return Ok(None);
    }
    let Some(endpoint) = endpoint else {
        send(
            profile,
            K2OutboundFrame::PairState(pair_error(code, "serviceUnavailable")),
        )?;
        return Ok(None);
    };
    if cooling {
        send(
            profile,
            K2OutboundFrame::PairState(pair_error(code, "cooldown")),
        )?;
        return Ok(None);
    }
    if profile
        .confirmation
        .as_ref()
        .is_some_and(|(_, at, _)| at.elapsed() < PAIR_TIMEOUT)
    {
        return Ok(None);
    }
    profile.confirmation = Some((code.into(), Instant::now(), endpoint));
    send(
        profile,
        K2OutboundFrame::PairState(K2PairState {
            state: PairState::Pending,
            code: Some(code.into()),
            secret: None,
            label: None,
            reason: None,
        }),
    )?;
    Ok(Some(Prompt::Pair {
        install: link.install.clone(),
        id: link.id.clone(),
        browser: profile.browser,
        code: code.into(),
    }))
}

fn pair_error(code: &str, reason: &str) -> K2PairState {
    K2PairState {
        state: PairState::Error,
        code: Some(code.into()),
        secret: None,
        label: None,
        reason: Some(reason.into()),
    }
}

fn pending(profile: &Profile, id: &str, code: &str, endpoint: Option<&Endpoint>) -> bool {
    !profile.paired
        && profile.id == id
        && profile
            .confirmation
            .as_ref()
            .is_some_and(|(seen, at, owner)| {
                endpoint == Some(owner) && seen == code && at.elapsed() < PAIR_TIMEOUT
            })
}
