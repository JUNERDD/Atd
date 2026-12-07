use crate::capabilities::client::{Service, decode};
use ai_win_relay::{Endpoint, RelayState, control_stream::ControlReply};
use reqwest::Method;
use serde_json::{Value, json};
use std::{
    sync::{
        Arc,
        mpsc::{Receiver, SyncSender, sync_channel},
    },
    thread,
};

use super::model::{Proof, RunKey};

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) enum Operation {
    Stop(RunKey),
    Respond(Proof),
}

pub(super) struct Job {
    pub endpoint: Endpoint,
    pub connection: ControlReply,
    pub operation: Operation,
    pub body: Value,
}

pub(super) enum Outcome {
    Stopped(Value),
    Answered,
    Stale,
    Failed,
}

pub(super) struct Completed {
    pub endpoint: Endpoint,
    pub generation: u64,
    pub operation: Operation,
    pub outcome: Outcome,
}

pub(super) struct Worker {
    inbox: Receiver<Completed>,
    submit: SyncSender<Job>,
}

impl Worker {
    pub(super) fn start(
        relay: Arc<RelayState>,
        wake: Arc<dyn Fn() + Send + Sync>,
    ) -> Result<Self, String> {
        let service = Service::new(relay)?;
        let (submit, requests) = sync_channel(1);
        let (done, inbox) = sync_channel(2);
        thread::Builder::new()
            .name("windows-task-activity".into())
            .spawn(move || {
                while let Ok(job) = requests.recv() {
                    let result = execute(&service, job);
                    if done.send(result).is_err() {
                        break;
                    }
                    wake();
                }
            })
            .map_err(|error| error.to_string())?;
        Ok(Self { inbox, submit })
    }

    pub(super) fn send(&self, job: Job) -> bool {
        self.submit.try_send(job).is_ok()
    }

    pub(super) fn completed(&self) -> impl Iterator<Item = Completed> + '_ {
        self.inbox.try_iter()
    }
}

fn execute(service: &Service, job: Job) -> Completed {
    let outcome = request(service, &job);
    Completed {
        endpoint: job.endpoint,
        generation: job.connection.generation(),
        operation: job.operation,
        outcome,
    }
}

fn request(service: &Service, job: &Job) -> Outcome {
    if !job.connection.is_connected() {
        return Outcome::Stale;
    }
    let path = match &job.operation {
        Operation::Stop(key) => format!("/v1/tasks/{}/runs/{}/cancel", key.task, key.run),
        Operation::Respond(_) => "/v1/confirms".to_owned(),
    };
    let Ok(response) = service.request(&job.endpoint, Method::POST, &path, Some(&job.body)) else {
        return Outcome::Failed;
    };
    if matches!(response.status().as_u16(), 404 | 409 | 410) {
        return Outcome::Stale;
    }
    let Ok(value) = decode(response) else {
        return Outcome::Failed;
    };
    match &job.operation {
        Operation::Stop(_) => {
            let queue = &value["unsent"];
            if valid_lines(&queue["steering"]) && valid_lines(&queue["followUp"]) {
                Outcome::Stopped(json!({"steering":queue["steering"],"followUp":queue["followUp"]}))
            } else {
                Outcome::Failed
            }
        }
        Operation::Respond(proof)
            if value["request"]["id"] == proof.id
                && value["request"]["revision"] == proof.revision
                && value["resolved"] == true =>
        {
            Outcome::Answered
        }
        Operation::Respond(_) => Outcome::Stale,
    }
}

fn valid_lines(value: &Value) -> bool {
    value
        .as_array()
        .is_some_and(|lines| lines.iter().all(Value::is_string))
}
