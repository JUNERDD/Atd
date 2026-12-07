mod asks;
mod captures;
mod deadline;
mod observation;
mod pairing;
mod presentation;
mod recovery;
pub(super) mod renewal;
mod runs;
mod scroll;
pub(super) mod stops;
pub(super) mod targets;
use pairing::pair_prompt;
pub use presentation::unavailable;

use ai_win_core::capabilities::arbiter::DeviceArbiter;
use ai_win_relay::{Endpoint, RelayState};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, VecDeque},
    io,
    sync::{Arc, Mutex, mpsc},
    time::Instant,
};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

use super::{
    extension_mirror::{self, Folder},
    identity, manifest,
    native_host::hello,
    store::{self, Store},
};
use crate::capabilities::shell_modules::Context;

pub struct Channel {
    relay: Arc<RelayState>,
    devices: DeviceArbiter,
    api: Option<crate::capabilities::client::Service>,
    wake: Arc<dyn Fn() + Send + Sync>,
    inner: Mutex<Inner>,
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
    publisher: super::BrowserIdentity,
    process: Arc<identity::HeldProcess>,
    build: Option<String>,
    paired: bool,
    capture_supported: bool,
    scroll_supported: bool,
    tx: mpsc::SyncSender<Value>,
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
    OpenTask(String),
    Withdraw {
        proof: stops::StopProof,
        unsent: Value,
    },
}

impl Channel {
    pub fn new(ctx: &Context) -> Result<Self, String> {
        let captures = captures::Captures::open(recovery::Journal::local(), &ctx.devices)?;
        Ok(Self {
            relay: ctx.relay.clone(),
            devices: ctx.devices.clone(),
            api: crate::capabilities::client::Service::new(ctx.relay.clone()).ok(),
            wake: ctx.wake.clone(),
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
        })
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
        hello_frame: Value,
        publisher: super::BrowserIdentity,
        process: Arc<identity::HeldProcess>,
        tx: mpsc::SyncSender<Value>,
    ) -> io::Result<Link> {
        let install = hello_frame["installationId"]
            .as_str()
            .filter(|value| valid_id(value))
            .ok_or_else(identity::denied)?;
        if hello_frame["t"] != "hello" || hello_frame["flavor"] != hello::FLAVOR {
            return Err(identity::denied());
        }
        let build = hello_frame["build"]
            .as_str()
            .filter(|value| (1..=64).contains(&value.len()));
        let mut state = self.inner.lock().unwrap();
        // Two live connections cannot claim the same installation id. After disconnect the
        // stored pairing secret is checked again, including the verified browser identity.
        if state.profiles.contains_key(install) {
            return Err(identity::denied());
        }
        let paired = if let Some(store) = state.store.as_mut() {
            if store.entries().get(install).is_some_and(|record| {
                record.accepts(
                    publisher.label,
                    hello_frame["secret"].as_str().unwrap_or_default(),
                )
            }) {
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
            capture_supported: hello_frame["selectedCapture"] == 8,
            scroll_supported: hello_frame["selectedCapture"] == 8,
            tx,
            confirmation: None,
        };
        send(&profile, self.welcome(install, &profile, &state))?;
        state.profiles.insert(install.to_owned(), profile);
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
            let _ = send(profile, json!({"v":1,"t":"unpaired"}));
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
            state.runs.remove_install(&link.install);
            drop(state);
            (self.wake)();
        }
    }

    pub fn receive(self: &Arc<Self>, link: &Link, frame: Value) -> io::Result<()> {
        if matches!(frame["t"].as_str(), Some("cdp" | "cdp.settled")) {
            self.capture_frame(link, frame);
            return Ok(());
        }
        if matches!(
            frame["t"].as_str(),
            Some("ask" | "tab.handed" | "tab.state" | "run.hold" | "tab.released" | "run.stop")
        ) {
            return self.receive_run(link, frame);
        }
        let mut state = self.inner.lock().unwrap();
        let cooling = state.cooldown.is_some_and(|until| Instant::now() < until);
        let Some(profile) = state
            .profiles
            .get_mut(&link.install)
            .filter(|p| p.id == link.id)
        else {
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
                let known = state.runs.tasks.get(&link.install).map(String::as_str);
                if requested.is_some() && requested == known {
                    known.map(|task| Prompt::OpenTask(task.to_owned()))
                } else {
                    Some(Prompt::App)
                }
            }
            _ => None,
        };
        if let Some(prompt) = prompt {
            if state.prompts.len() == 16 {
                return Err(identity::denied());
            }
            state.prompts.push_back(prompt);
            drop(state);
            (self.wake)();
        }
        Ok(())
    }
}

fn valid_id(value: &str) -> bool {
    (1..=128).contains(&value.len())
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}

fn send(profile: &Profile, frame: Value) -> io::Result<()> {
    profile
        .tx
        .try_send(frame)
        .map_err(|_| io::ErrorKind::ConnectionAborted.into())
}

fn now() -> String {
    OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .expect("UTC time formats as RFC3339")
}
