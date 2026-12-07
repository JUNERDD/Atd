use crate::capabilities::client::{Service, decode};
use ai_win_relay::{Endpoint, RelayState};
use reqwest::Method;
use serde_json::{Value, json};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{Receiver, SyncSender, sync_channel},
    },
    thread,
};

use super::model::{Feed, MAX_NOTICES, Target, identifier};

pub(super) enum Job {
    Pull {
        endpoint: Endpoint,
        connection: u64,
        feed: Feed,
    },
    Ack {
        endpoint: Endpoint,
        connection: u64,
        feed: Feed,
        ids: Vec<String>,
    },
    Activate {
        endpoint: Endpoint,
        target: Target,
        body: Option<Value>,
        connection: u64,
        generation: u64,
        permit: Receiver<()>,
    },
}

pub(super) enum ResultKind {
    Pending(Feed, Option<Vec<Value>>),
    Acknowledged(Feed, bool),
    Activated(u64, Option<Target>),
}

pub(super) struct Completed {
    pub endpoint: Endpoint,
    pub connection: u64,
    pub result: ResultKind,
}

pub(super) struct Worker {
    submit: SyncSender<Job>,
    pub results: Receiver<Completed>,
    exit: Arc<AtomicBool>,
}

impl Worker {
    pub(super) fn start(
        relay: Arc<RelayState>,
        wake: Arc<dyn Fn() + Send + Sync>,
        generation: Arc<AtomicU64>,
    ) -> Result<Self, String> {
        let service = Service::new(relay)?;
        let (submit, pending) = sync_channel(16);
        let (ready, results) = sync_channel(16);
        let exit = Arc::new(AtomicBool::new(false));
        let closed = exit.clone();
        thread::Builder::new()
            .name("windows-notices".into())
            .spawn(move || {
                while let Ok(job) = pending.recv() {
                    if closed.load(Ordering::Acquire) {
                        break;
                    }
                    let response = execute(&service, job, &generation);
                    if ready.send(response).is_err() {
                        break;
                    }
                    wake();
                }
            })
            .map_err(|error| error.to_string())?;
        Ok(Self {
            submit,
            results,
            exit,
        })
    }

    pub(super) fn send(&self, job: Job) -> bool {
        self.submit.try_send(job).is_ok()
    }

    pub(super) fn stop(&self) {
        self.exit.store(true, Ordering::Release);
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.stop();
    }
}

fn execute(service: &Service, job: Job, current: &AtomicU64) -> Completed {
    match job {
        Job::Pull {
            endpoint,
            connection,
            feed,
        } => {
            let result = read(service, &endpoint, feed);
            Completed {
                endpoint,
                connection,
                result: ResultKind::Pending(feed, result),
            }
        }
        Job::Ack {
            endpoint,
            connection,
            feed,
            ids,
        } => {
            let route = format!("{}/ack", feed.route());
            let success = service
                .request(&endpoint, Method::POST, &route, Some(&json!({"ids":ids})))
                .is_ok_and(|response| response.status().is_success());
            Completed {
                endpoint,
                connection,
                result: ResultKind::Acknowledged(feed, success),
            }
        }
        Job::Activate {
            endpoint,
            connection,
            target,
            body,
            generation,
            permit,
        } => {
            let live = || current.load(Ordering::Acquire) == generation;
            let ready = if permit.recv().is_ok() && live() {
                activate(service, &endpoint, target, body.as_ref(), live)
            } else {
                None
            };
            Completed {
                endpoint,
                connection,
                result: ResultKind::Activated(generation, ready),
            }
        }
    }
}

fn read(service: &Service, endpoint: &Endpoint, feed: Feed) -> Option<Vec<Value>> {
    let response = decode(
        service
            .request(endpoint, Method::GET, feed.route(), None)
            .ok()?,
    )
    .ok()?;
    let rows = response["notices"].as_array()?;
    if rows.len() > MAX_NOTICES
        || rows
            .iter()
            .any(|notice| identifier(&notice["id"]).is_none())
    {
        return None;
    }
    Some(rows.clone())
}

fn activate(
    service: &Service,
    endpoint: &Endpoint,
    target: Target,
    body: Option<&Value>,
    live: impl Fn() -> bool,
) -> Option<Target> {
    let route = match &target {
        Target::Task(id) => format!("/v1/tasks/{id}"),
        Target::Plugin(id) => format!("/v1/plugins/{id}"),
        Target::Automations => return Some(target),
    };
    let resolved = decode(service.request(endpoint, Method::GET, &route, None).ok()?).ok()?;
    let valid = match &target {
        Target::Task(id) => resolved["task"]["id"] == id.as_str(),
        Target::Plugin(id) => {
            resolved["plugin"]["id"] == id.as_str() && resolved["plugin"]["enabled"] == true
        }
        Target::Automations => false,
    };
    if !valid || !live() {
        return None;
    }
    if let Some(body) = body
        && matches!(target, Target::Task(_))
    {
        let accepted = service
            .request(endpoint, Method::POST, "/v1/confirms", Some(body))
            .ok()
            .and_then(|response| decode(response).ok())
            .is_some_and(|response| response["resolved"] == true);
        if accepted {
            return None;
        }
    }
    Some(target)
}
