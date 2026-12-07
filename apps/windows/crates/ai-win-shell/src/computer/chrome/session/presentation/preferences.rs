use super::Channel;
use crate::app::platform::system_locale;
#[path = "display.rs"]
mod display;
use ai_win_relay::Endpoint;
use display::Display;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    sync::Arc,
    time::{Duration, Instant},
};

pub(in super::super) struct Preferences {
    display: Display,
    last: Option<(Endpoint, Instant)>,
    reading: bool,
    sent: BTreeMap<String, Display>,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            // No service settings have arrived yet. Use the Windows UI language and keep
            // animation off until the user preference is known.
            display: Display {
                language: system_locale(),
                glow: false,
            },
            last: None,
            reading: false,
            sent: BTreeMap::new(),
        }
    }
}

impl Preferences {
    pub(super) fn wire(&self) -> Value {
        self.display.wire()
    }

    fn begin(&mut self, endpoint: &Endpoint) -> bool {
        if self.reading
            || self.last.as_ref().is_some_and(|(previous, at)| {
                previous == endpoint && at.elapsed() < Duration::from_secs(5)
            })
        {
            return false;
        }
        self.last = Some((endpoint.clone(), Instant::now()));
        self.reading = true;
        true
    }
}

impl Channel {
    // Called on the authenticated pipe thread, before its first welcome is constructed.
    pub(in super::super) fn initial_preferences(&self) {
        if let Some(endpoint) = self.preference_read() {
            self.read_preferences(&endpoint);
        }
    }

    fn preference_read(&self) -> Option<Endpoint> {
        let endpoint = self.relay.endpoint()?;
        self.preferences
            .lock()
            .ok()?
            .begin(&endpoint)
            .then_some(endpoint)
    }

    fn read_preferences(&self, endpoint: &Endpoint) {
        let display = self
            .api
            .as_ref()
            .and_then(|api| Display::read(api, endpoint, system_locale()));
        let mut prefs = self.preferences.lock().unwrap();
        if let Some(display) = display
            && self.relay.endpoint().as_ref() == Some(endpoint)
        {
            prefs.display = display;
        }
        prefs.reading = false;
        drop(prefs);
        (self.wake)();
    }

    pub(crate) fn tick_preferences(self: &Arc<Self>) {
        let state = self.inner.lock().unwrap();
        let mut prefs = self.preferences.lock().unwrap();
        prefs
            .sent
            .retain(|id, _| state.profiles.values().any(|profile| &profile.id == id));
        if state.profiles.is_empty() {
            return;
        }
        let value = prefs.display;
        for profile in state.profiles.values() {
            if prefs.sent.get(&profile.id) == Some(&value) || !state.permits_pairing(profile) {
                continue;
            }
            let update = json!({"v":1,"t":"prefs","language":value.language.renderer_language(),"glowEffects":value.glow});
            if profile.tx.try_send(update).is_ok() {
                prefs.sent.insert(profile.id.clone(), value);
            }
        }
        drop(prefs);
        drop(state);
        // The authenticated native control stream has no settings invalidation. Read only
        // while a verified browser is connected, with one bounded request in flight.
        if let Some(endpoint) = self.preference_read() {
            let channel = self.clone();
            if std::thread::Builder::new()
                .name("chrome-display-preferences".into())
                .spawn(move || channel.read_preferences(&endpoint))
                .is_err()
            {
                self.preferences.lock().unwrap().reading = false;
            }
        }
    }
}
