mod actions;
mod addon_installs;
mod attestation;
mod verify_command;
pub(crate) use verify_command::verify_browser_command;
mod authorization;
mod desktop;
mod dialog;
mod endpoint_marker;
mod listener;
mod locators;
mod managed_chrome;
mod manifest_contract;
mod mcp_protocol;
mod node_process;
mod observation;
mod operations;
mod paths;
mod renderer;
mod resolution;
mod scope;
mod selected_worker;
mod socket;
mod worker_process;

use self::{
    authorization::Authorization, managed_chrome::Browser, mcp_protocol::PLAYWRIGHT_VERSION,
    operations::Target, scope::Scope, worker_process::Worker,
};
use super::engines::BrowserPublisherTrust;
use crate::capabilities::{client::Service, shell_modules::Context};
use ai_win_core::capabilities::arbiter::DeviceArbiter;
use ai_win_driver_kit::computer::{admission::Envelope, validation::error};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

pub(super) use renderer::Bridge;

pub(super) struct Owner {
    data: PathBuf,
    api: Service,
    devices: DeviceArbiter,
    trust: Arc<dyn BrowserPublisherTrust>,
    generation: AtomicU64,
    state: Mutex<State>,
    availability: Mutex<Availability>,
    wake: Arc<dyn Fn() + Send + Sync>,
}

#[derive(Default)]
struct Availability {
    checked: Option<Instant>,
    probing: bool,
    addon: bool,
    ready: bool,
}

#[derive(Default)]
struct State {
    browsers: HashMap<String, Session>,
    targets: HashMap<String, Target>,
    pending: HashMap<String, Pending>,
    temporary: HashMap<(String, String), Authorization>,
}

struct Pending {
    scope: Scope,
    run: String,
    persistent: bool,
    added: Instant,
}

struct Session {
    browser: Browser,
    directory: PathBuf,
    run: Option<String>,
    worker: Option<Worker>,
}

impl State {
    fn revoke_all(&mut self, data: &Path) {
        self.targets.clear();
        self.pending.clear();
        self.temporary.clear();
        let temporary = self
            .browsers
            .iter()
            .filter(|(_, session)| session.run.is_some())
            .map(|(profile, _)| profile.clone())
            .collect::<Vec<_>>();
        for id in temporary {
            self.browsers.remove(&id);
            renderer::remove_temporary(data, &id);
        }
        self.browsers.retain(|_, session| {
            session.worker = None;
            session.browser.live()
        });
    }

    fn cancel(&mut self, run: &str, data: &Path) {
        self.temporary.retain(|(owner, _), _| owner != run);
        let mut profiles = Vec::new();
        self.targets.retain(|_, target| {
            if target.auth.run == run {
                profiles.push(target.auth.scope.profile.clone());
            }
            target.auth.run != run
        });
        self.pending.retain(|_, pending| {
            if pending.run == run {
                profiles.push(pending.scope.profile.clone());
            }
            pending.run != run
        });
        for profile_id in profiles {
            if let Some(session) = self.browsers.get_mut(&profile_id) {
                session.worker = None;
            }
        }
        let temporary = self
            .browsers
            .iter()
            .filter(|(_, session)| session.run.as_deref() == Some(run))
            .map(|(profile, _)| profile.clone())
            .collect::<Vec<_>>();
        for id in temporary {
            self.browsers.remove(&id);
            renderer::remove_temporary(data, &id);
        }
    }
}

pub(super) fn build(
    context: &Context,
    trust: Arc<dyn BrowserPublisherTrust>,
) -> Option<(Arc<Owner>, Bridge)> {
    let data = crate::lifecycle::data_dir().ok()?;
    let api = Service::new(context.relay.clone()).ok()?;
    let owner = Arc::new(Owner {
        data,
        api,
        devices: context.devices.clone(),
        trust,
        generation: AtomicU64::new(1),
        state: Mutex::new(State::default()),
        availability: Mutex::new(Availability::default()),
        wake: context.wake.clone(),
    });
    Some((owner.clone(), Bridge { owner }))
}

impl Owner {
    pub(super) fn profile(self: &Arc<Self>) -> Option<Value> {
        let ready = {
            let mut availability = self.availability.lock().ok()?;
            let due = availability
                .checked
                .is_none_or(|at| at.elapsed() >= Duration::from_secs(10));
            if due && !availability.probing {
                availability.probing = true;
                let probe = self.clone();
                let spawned = thread::Builder::new()
                    .name("managed-browser-probe".into())
                    .spawn(move || {
                        let install = addon_installs::installed(&probe.api, &probe.data).ok();
                        let ready = install.is_some() && managed_chrome::browser_installed();
                        if let Ok(mut state) = probe.state.try_lock() {
                            for session in state.browsers.values_mut() {
                                if session.worker.as_ref().is_some_and(|worker| {
                                    install
                                        .as_ref()
                                        .is_none_or(|active| active.stamp != worker.stamp)
                                }) {
                                    session.worker = None;
                                }
                            }
                        }
                        if let Ok(mut availability) = probe.availability.lock() {
                            *availability = Availability {
                                checked: Some(Instant::now()),
                                probing: false,
                                addon: install.is_some(),
                                ready,
                            };
                        }
                        (probe.wake)();
                    });
                if spawned.is_err() {
                    availability.probing = false;
                    availability.checked = Some(Instant::now());
                    availability.ready = false;
                    availability.addon = false;
                }
            }
            availability.ready
        };
        ready.then(|| {
            json!({
                "engine":"playwright", "engineVersion":PLAYWRIGHT_VERSION,
                "os":"Windows", "arch":if cfg!(target_arch = "aarch64") {"arm64"} else {"x86_64"},
                "targetKinds":["browser"], "actions":actions::KINDS,
                "effects":actions::EFFECTS, "delivery":["background"],
                "affectsSystemInput":false, "qualification":"unqualified",
                "evidence":"Attended, user-opened Atd browser profile on an unlocked desktop."
            })
        })
    }

    pub(super) fn disconnect(&self) {
        self.generation.fetch_add(1, Ordering::AcqRel);
        if let Ok(mut state) = self.state.lock() {
            state.revoke_all(&self.data);
        }
    }

    pub(super) fn cancel(&self, run_id: &str) {
        self.generation.fetch_add(1, Ordering::AcqRel);
        if let Ok(mut state) = self.state.lock() {
            state.cancel(run_id, &self.data);
        }
    }
}

pub(super) fn dispatch(
    owner: Option<&Owner>,
    op: &Value,
    envelope: &Envelope,
    host_generation: u64,
    stopped: &dyn Fn() -> bool,
) -> Option<Result<Value, Value>> {
    let kind = op["kind"].as_str()?;
    if !operations::owns(op, kind) {
        return None;
    }
    let Some(owner) = owner else {
        return Some(Err(error(
            "hostUnavailable",
            "The managed browser is unavailable",
        )));
    };
    let generation = owner.generation.load(Ordering::Acquire);
    let stopped = || stopped() || generation != owner.generation.load(Ordering::Acquire);
    let Ok(mut state) = owner.state.lock() else {
        return Some(Err(error(
            "hostUnavailable",
            "The managed browser state is unavailable",
        )));
    };
    Some(owner.serve(&mut state, kind, op, envelope, host_generation, &stopped))
}

fn opening_required() -> Value {
    json!({"code":"noBackgroundRoute","reason":"openBrowser",
        "message":"Open the isolated browser profile to continue on Windows."})
}
