use super::{Channel, Link, Profile, Prompt, identity, now, send};
use ai_win_relay::Endpoint;
use serde_json::{Value, json};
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
        let result = match allowed {
            Some(true) => state
                .store
                .as_mut()
                .ok_or_else(identity::denied)
                .and_then(|store| store.pair(install, &publisher, now()))
                .map(|secret| json!({"state":"paired","secret":secret,"label":browser})),
            Some(false) => {
                state.cooldown = Some(Instant::now() + Duration::from_secs(10));
                Ok(json!({"state":"denied"}))
            }
            None => Ok(json!({"state":"error", "reason":"busy"})),
        };
        let mut frame = result.unwrap_or_else(|_| json!({"state":"error","reason":"failed"}));
        let profile = state
            .profiles
            .get_mut(install)
            .expect("profile retained by state lock");
        profile.confirmation = None;
        profile.paired = frame["state"] == "paired";
        let paired = profile.paired;
        frame["v"] = json!(1);
        frame["t"] = json!("pair.state");
        frame["code"] = json!(code);
        let _ = send(profile, frame);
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
    frame: &Value,
    cooling: bool,
    endpoint: Option<Endpoint>,
) -> io::Result<Option<Prompt>> {
    let Some(code) = frame["code"].as_str().filter(|code| {
        code.len() == 4
            && code
                .bytes()
                .all(|byte| b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789".contains(&byte))
    }) else {
        return Ok(None);
    };
    if profile.paired {
        return Ok(None);
    }
    let Some(endpoint) = endpoint else {
        send(
            profile,
            json!({"v":1,"t":"pair.state","state":"error","code":code,"reason":"serviceUnavailable"}),
        )?;
        return Ok(None);
    };
    if cooling {
        send(
            profile,
            json!({"v":1,"t":"pair.state","state":"error","code":code,"reason":"cooldown"}),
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
        json!({"v":1,"t":"pair.state","state":"pending","code":code}),
    )?;
    Ok(Some(Prompt::Pair {
        install: link.install.clone(),
        id: link.id.clone(),
        browser: profile.browser,
        code: code.into(),
    }))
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
