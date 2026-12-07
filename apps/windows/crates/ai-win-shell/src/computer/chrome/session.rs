mod ask_updates;
mod ask_view;
mod asks;
mod captures;
mod cdp_op;
mod inbound;
mod observation;
mod pairing;
mod presentation;
mod preview;
mod recovery;
pub(super) mod renewal;
mod runs;
mod scroll;
pub(super) mod stops;
pub(super) mod targets;
pub(super) use inbound::OpenTaskProof;

use super::{
    extension_mirror::{self, Folder},
    manifest,
    store::{self, Store},
};
use crate::capabilities::shell_modules::Context;
use ai_win_chrome_host::{
    hello,
    identity::{self, BrowserIdentity, HeldProcess},
    k2::{ChromeFlavor, K2InboundFrame, K2OutboundFrame},
};
use ai_win_core::capabilities::arbiter::DeviceArbiter;
use ai_win_driver_kit::computer::validation::{now_rfc3339 as now, valid_id};
use ai_win_relay::{Endpoint, RelayState};
use serde_json::Value;
use std::{
    collections::{BTreeMap, VecDeque},
    io,
    sync::{Arc, Mutex, mpsc},
    time::Instant,
};

pub struct Channel {
    relay: Arc<RelayState>,
    devices: DeviceArbiter,
    api: Option<crate::capabilities::client::Service>,
    wake: Arc<dyn Fn() + Send + Sync>,
    inner: Mutex<Inner>,
    preferences: Mutex<presentation::Preferences>,
}

struct Inner {
    store: Option<Store>,
    hosts: (&'static str, Vec<&'static str>),
    folder: Folder,
    profiles: BTreeMap<String, Profile>,
    prompts: VecDeque<Prompt>,
    cooldown: Option<Instant>,
    refresh_generation: u64,
    runs: runs::Runs,
    renewals: BTreeMap<&'static str, renewal::Renewal>,
    authorization_generation: u64,
}

pub struct Link {
    pub id: String,
    install: String,
}

struct Profile {
    id: String,
    browser: &'static str,
    publisher: BrowserIdentity,
    process: Arc<HeldProcess>,
    build: Option<String>,
    paired: bool,
    selected_capture: bool,
    tx: mpsc::SyncSender<K2OutboundFrame>,
    confirmation: Option<(String, Instant, Endpoint)>,
}

#[derive(Debug)]
pub enum Prompt {
    Pair {
        install: String,
        id: String,
        browser: &'static str,
        code: String,
    },
    App,
    Settings,
    Renew(renewal::Renewal),
    OpenTask(OpenTaskProof),
    Withdraw {
        proof: stops::StopProof,
        unsent: Value,
    },
}

impl Channel {
    pub fn new(ctx: &Context) -> Self {
        let captures = captures::Captures::open(recovery::Journal::local(), &ctx.devices);
        Self {
            relay: ctx.relay.clone(),
            devices: ctx.devices.clone(),
            api: crate::capabilities::client::Service::new(ctx.relay.clone()).ok(),
            wake: ctx.wake.clone(),
            preferences: Default::default(),
            inner: Mutex::new(Inner {
                store: Store::load().ok(),
                hosts: ("failed", Vec::new()),
                folder: Folder::default(),
                profiles: BTreeMap::new(),
                prompts: VecDeque::new(),
                cooldown: None,
                refresh_generation: 0,
                runs: runs::Runs {
                    captures,
                    ..Default::default()
                },
                renewals: BTreeMap::new(),
                authorization_generation: 0,
            }),
        }
    }

    #[cfg(test)]
    pub fn disconnected_for_test(ctx: &Context) -> Self {
        Self {
            relay: ctx.relay.clone(),
            devices: ctx.devices.clone(),
            api: None,
            wake: ctx.wake.clone(),
            preferences: Default::default(),
            inner: Mutex::new(Inner {
                store: None,
                hosts: ("failed", Vec::new()),
                folder: Folder::default(),
                profiles: BTreeMap::new(),
                prompts: VecDeque::new(),
                cooldown: None,
                refresh_generation: 0,
                runs: runs::Runs::default(),
                renewals: BTreeMap::new(),
                authorization_generation: 0,
            }),
        }
    }

    pub fn refresh(self: &Arc<Self>, available: bool) {
        let generation = {
            let mut state = self.inner.lock().unwrap();
            state.refresh_generation = state.refresh_generation.wrapping_add(1);
            state.refresh_generation
        };
        let channel = self.clone();
        std::thread::spawn(move || {
            let hosts = if available {
                manifest::install()
            } else {
                ("failed", Vec::new())
            };
            let folder = extension_mirror::prepare();
            let mut state = channel.inner.lock().unwrap();
            if state.refresh_generation != generation {
                return;
            }
            state.revoke_stale_publishers();
            state.hosts = hosts;
            state.folder = folder;
            for (install, profile) in &state.profiles {
                let _ = profile
                    .tx
                    .try_send(channel.welcome(install, profile, &state));
            }
            drop(state);
            (channel.wake)();
        });
    }

    pub fn listener_failed(&self) {
        let mut state = self.inner.lock().unwrap();
        state.hosts = ("failed", Vec::new());
        drop(state);
        (self.wake)();
    }

    pub fn connect(
        &self,
        frame: K2InboundFrame,
        publisher: BrowserIdentity,
        process: Arc<HeldProcess>,
        tx: mpsc::SyncSender<K2OutboundFrame>,
    ) -> io::Result<Link> {
        let K2InboundFrame::Hello(hello_frame) = frame else {
            return Err(identity::denied());
        };
        let expected_flavor = if cfg!(debug_assertions) {
            ChromeFlavor::Dev
        } else {
            ChromeFlavor::Release
        };
        if !valid_id(&hello_frame.installation_id) || hello_frame.flavor != expected_flavor {
            return Err(identity::denied());
        }
        let install = hello_frame.installation_id.as_str();
        let build = hello_frame
            .build
            .as_deref()
            .filter(|value| (1..=64).contains(&value.len()));
        self.initial_preferences();
        let mut state = self.inner.lock().unwrap();
        // Two live connections cannot claim the same installation id. After disconnect the
        // stored pairing secret is checked again, including the verified browser identity.
        if state.profiles.contains_key(install)
            || process.has_exited()
            || state
                .store
                .as_ref()
                .is_none_or(|store| !store.permits_pairing(&publisher))
        {
            return Err(identity::denied());
        }
        let paired = if let Some(store) = state.store.as_mut() {
            if store.trusted(&publisher)
                && store.entries().get(install).is_some_and(|record| {
                    record.accepts(
                        publisher.label,
                        hello_frame.secret.as_deref().unwrap_or_default(),
                    )
                })
            {
                store.touch(install, now())?;
                true
            } else {
                false
            }
        } else {
            false
        };
        let id = store::random_hex()?;
        let profile = Profile {
            id: id.clone(),
            browser: publisher.label,
            publisher,
            process,
            build: build.map(str::to_owned),
            paired,
            selected_capture: hello_frame.supports_selected_capture(),
            tx,
            confirmation: None,
        };
        send(&profile, self.welcome(install, &profile, &state))?;
        state.profiles.insert(install.to_owned(), profile);
        self.publish_asks(&mut state);
        drop(state);
        (self.wake)();
        Ok(Link {
            id,
            install: install.to_owned(),
        })
    }

    pub fn disconnect(&self, install: &str) -> Result<(), String> {
        let mut state = self.inner.lock().unwrap();
        state
            .store
            .as_mut()
            .ok_or("The pairing store is unavailable")?
            .disconnect(install)
            .map_err(|e| e.to_string())?;
        if let Some(profile) = state.profiles.get_mut(install) {
            profile.paired = false;
            profile.confirmation = None;
            let _ = send(profile, K2OutboundFrame::Unpaired);
        }
        state.runs.remove_install(install);
        drop(state);
        (self.wake)();
        Ok(())
    }

    pub fn closed(&self, link: &Link) {
        let mut state = self.inner.lock().unwrap();
        if state
            .profiles
            .get(&link.install)
            .is_some_and(|profile| profile.id == link.id)
        {
            state.profiles.remove(&link.install);
            state.runs.close_link(&link.install);
            drop(state);
            (self.wake)();
        }
    }
}

#[cfg(test)]
pub(crate) fn fixture_recovery(
    path: std::path::PathBuf,
    devices: &DeviceArbiter,
) -> Result<Box<dyn Fn() -> Result<(), String> + Send>, String> {
    let journal = recovery::Journal::at(path);
    let devices = devices.clone();
    let captures = Mutex::new(captures::Captures::open(journal, &devices));
    Ok(Box::new(move || {
        captures.lock().unwrap().reload_recovery(&devices)
    }))
}

fn send(profile: &Profile, frame: K2OutboundFrame) -> io::Result<()> {
    profile
        .tx
        .try_send(frame)
        .map_err(|_| io::ErrorKind::ConnectionAborted.into())
}
