use super::command::{self, Binding, Candidate};
use crate::capabilities::client::{Service, decode};
use ai_win_relay::{Endpoint, RelayState};
use reqwest::Method;
use std::{
    sync::{
        Arc,
        mpsc::{Receiver, SyncSender, sync_channel},
    },
    thread,
    time::Instant,
};

#[derive(Clone)]
pub(super) struct Runtime {
    pub plugin: String,
    pub name: String,
    pub state: String,
    pub reason: Option<String>,
}

#[derive(Clone, Copy)]
pub(super) enum Operation {
    Stop,
    Restart,
}

enum Tell {
    Read(Endpoint, u64),
    Change(Endpoint, u64, String, Operation),
    Inspect(Endpoint, u64, Instant, Candidate),
}

pub(super) struct Update {
    pub endpoint: Endpoint,
    pub generation: u64,
    pub result: ResultKind,
}
pub(super) enum ResultKind {
    Runtimes(Vec<Runtime>, bool),
    Command(Instant, Option<Binding>),
}

pub(super) struct Worker {
    inbox: Receiver<Update>,
    sender: SyncSender<Tell>,
}

impl Worker {
    pub(super) fn start(
        relay: Arc<RelayState>,
        wake: Arc<dyn Fn() + Send + Sync>,
    ) -> Result<Self, String> {
        let service = Service::new(relay)?;
        let (sender, requests) = sync_channel(4);
        let (outbox, inbox) = sync_channel(4);
        thread::Builder::new()
            .name("windows-tray-runtimes".into())
            .spawn(move || {
                while let Ok(request) = requests.recv() {
                    let update = match request {
                        Tell::Read(endpoint, generation) => {
                            runtimes(&service, endpoint, generation, false)
                        }
                        Tell::Change(endpoint, generation, id, op) => {
                            let verb = match op {
                                Operation::Stop => "stop",
                                Operation::Restart => "restart",
                            };
                            let path = format!("/v1/plugins/{id}/runtime/{verb}");
                            let success = service
                                .request(&endpoint, Method::POST, &path, None)
                                .is_ok_and(|response| response.status().is_success());
                            runtimes(&service, endpoint, generation, !success)
                        }
                        Tell::Inspect(endpoint, generation, ticket, candidate) => {
                            let result = ResultKind::Command(
                                ticket,
                                command::lookup(&service, &endpoint, &candidate),
                            );
                            Update {
                                endpoint,
                                generation,
                                result,
                            }
                        }
                    };
                    if outbox.send(update).is_err() {
                        break;
                    }
                    wake();
                }
            })
            .map_err(|error| error.to_string())?;
        Ok(Self { inbox, sender })
    }

    pub(super) fn results(&self) -> impl Iterator<Item = Update> + '_ {
        self.inbox.try_iter()
    }

    pub(super) fn refresh(&self, endpoint: Endpoint, generation: u64) {
        let _ = self.sender.try_send(Tell::Read(endpoint, generation));
    }

    pub(super) fn inspect(
        &self,
        endpoint: Endpoint,
        generation: u64,
        ticket: Instant,
        candidate: Candidate,
    ) -> bool {
        self.sender
            .try_send(Tell::Inspect(endpoint, generation, ticket, candidate))
            .is_ok()
    }

    pub(super) fn change(
        &self,
        endpoint: Endpoint,
        generation: u64,
        id: String,
        action: Operation,
    ) -> bool {
        self.sender
            .try_send(Tell::Change(endpoint, generation, id, action))
            .is_ok()
    }
}

fn runtimes(service: &Service, endpoint: Endpoint, generation: u64, failure: bool) -> Update {
    let result = ResultKind::Runtimes(read(service, &endpoint), failure);
    Update {
        endpoint,
        generation,
        result,
    }
}

fn read(service: &Service, endpoint: &Endpoint) -> Vec<Runtime> {
    let Some(body) = service
        .request(endpoint, Method::GET, "/v1/plugin-runtimes", None)
        .ok()
        .and_then(|response| decode(response).ok())
    else {
        return Vec::new();
    };
    body["runtimes"]
        .as_array()
        .into_iter()
        .flatten()
        .take(64)
        .filter_map(|row| {
            let plugin = row["pluginId"].as_str()?;
            ai_win_core::bridge::generated::native::PluginSurfaceOpenParamsPluginId::try_from(
                plugin.to_owned(),
            )
            .ok()?;
            let name = row["name"].as_str()?.chars().take(120).collect();
            let state = row["state"].as_str()?;
            if !matches!(state, "running" | "starting" | "stopping" | "failed") {
                return None;
            }
            let reason = row["failure"]["message"]
                .as_str()
                .map(|text| text.chars().take(120).collect());
            Some(Runtime {
                plugin: plugin.into(),
                name,
                state: state.into(),
                reason,
            })
        })
        .collect()
}
