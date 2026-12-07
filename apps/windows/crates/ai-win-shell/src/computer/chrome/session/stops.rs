use ai_win_relay::Endpoint;
use reqwest::Method;
use serde_json::{Value, json};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use super::{Channel, Inner, Link, Prompt};
use crate::capabilities::client::{Service, decode};

const STOP_WINDOW: Duration = Duration::from_secs(25);
const RETRY_DELAY: Duration = Duration::from_millis(700);
const MAX_ATTEMPTS: u8 = 3;

#[derive(Clone, Debug)]
pub struct StopProof {
    pub task: String,
    pub run: String,
    pub(super) install: String,
    connection: String,
    endpoint: Endpoint,
    generation: u64,
    until: Instant,
}

impl StopProof {
    pub(super) fn new(
        task: &str,
        run: &str,
        link: &Link,
        endpoint: Endpoint,
        generation: u64,
    ) -> Self {
        Self {
            task: task.into(),
            run: run.into(),
            install: link.install.clone(),
            connection: link.id.clone(),
            endpoint,
            generation,
            until: Instant::now() + STOP_WINDOW,
        }
    }

    fn matching(&self, other: &Self) -> bool {
        self.run == other.run
            && self.task == other.task
            && self.install == other.install
            && self.connection == other.connection
            && self.endpoint == other.endpoint
            && self.generation == other.generation
            && self.until == other.until
    }

    fn alive(&self, state: &Inner, endpoint: Option<&Endpoint>) -> bool {
        self.generation == state.authorization_generation
            && Instant::now() < self.until
            && endpoint.is_none_or(|seen| *seen == self.endpoint)
            && state.profiles.get(&self.install).is_some_and(|profile| {
                profile.paired && profile.id == self.connection && state.permits_pairing(profile)
            })
    }
}

pub(super) struct StopIntent {
    pub proof: StopProof,
    in_flight: bool,
    attempts: u8,
    retry: Instant,
}

impl StopIntent {
    pub fn new(proof: StopProof) -> Self {
        Self {
            proof,
            in_flight: false,
            attempts: 0,
            retry: Instant::now(),
        }
    }

    pub(super) fn begin_dispatch(&mut self) -> u8 {
        self.in_flight = true;
        self.attempts += 1;
        self.attempts
    }
}

fn in_flight<'a>(
    state: &'a mut Inner,
    proof: &StopProof,
    attempt: u8,
) -> Option<&'a mut StopIntent> {
    state.runs.stops.get_mut(&proof.run).filter(|intent| {
        intent.in_flight && intent.attempts == attempt && proof.matching(&intent.proof)
    })
}

impl Channel {
    pub fn retry_stops(self: &Arc<Self>) {
        let mut state = self.inner.lock().unwrap();
        let endpoint = self.relay.endpoint();
        let expired: Vec<_> = state
            .runs
            .stops
            .iter()
            .filter(|(_, intent)| {
                !intent.proof.alive(&state, endpoint.as_ref())
                    || (!intent.in_flight && intent.attempts >= MAX_ATTEMPTS)
            })
            .map(|(id, _)| id.clone())
            .collect();
        for id in expired {
            state.runs.stops.remove(&id);
            if let Some(run) = state.runs.active.get_mut(&id) {
                run.stopping = false;
            }
        }
        let Some(endpoint) = endpoint else { return };
        let next = state.runs.stops.values_mut().find(|intent| {
            !intent.in_flight && Instant::now() >= intent.retry && intent.proof.endpoint == endpoint
        });
        let Some(next) = next else { return };
        let proof = next.proof.clone();
        let attempt = next.begin_dispatch();
        drop(state);
        let channel = self.clone();
        std::thread::spawn(move || channel.stop_task(proof, attempt));
    }

    pub(super) fn stop_task(&self, proof: StopProof, attempt: u8) {
        let path = format!("/v1/tasks/{}/runs/{}/cancel", proof.task, proof.run);
        {
            let mut state = self.inner.lock().unwrap();
            let endpoint = self.relay.endpoint();
            if !proof.alive(&state, endpoint.as_ref()) {
                return;
            }
            let Some(intent) = in_flight(&mut state, &proof, attempt) else {
                return;
            };
            if endpoint.as_ref() != Some(&proof.endpoint) || !proof.endpoint.owner_is_current() {
                intent.in_flight = false;
                intent.retry = Instant::now() + RETRY_DELAY;
                return;
            }
        }
        let result = self
            .api
            .as_ref()
            .and_then(|api| request(api, &proof.endpoint, &path, &json!({})).ok())
            .filter(|response| matches_run(response, &proof.task, &proof.run));
        let mut state = self.inner.lock().unwrap();
        if !proof.alive(&state, self.relay.endpoint().as_ref()) {
            return;
        }
        let Some(intent) = in_flight(&mut state, &proof, attempt) else {
            return;
        };
        if let Some(response) = result {
            // This belongs only to the endpoint and pairing that accepted this exact run's Stop.
            state.runs.stops.remove(&proof.run);
            if let Some(unsent) = valid_unsent(&response["unsent"])
                && state.prompts.len() < 16
                && self.relay.endpoint().as_ref() == Some(&proof.endpoint)
            {
                state.prompts.push_back(Prompt::Withdraw { proof, unsent });
                drop(state);
                (self.wake)();
            }
        } else {
            intent.in_flight = false;
            intent.retry = Instant::now() + RETRY_DELAY;
            (self.wake)();
        }
    }

    pub fn validates_stop(&self, proof: &StopProof) -> bool {
        let endpoint = self.relay.endpoint();
        endpoint.as_ref() == Some(&proof.endpoint)
            && proof.endpoint.owner_is_current()
            && proof.alive(&self.inner.lock().unwrap(), endpoint.as_ref())
    }
}

fn matches_run(response: &Value, task: &str, run: &str) -> bool {
    response["task"]["id"] == task
        && response["task"]["runs"]
            .as_array()
            .is_some_and(|runs| runs.iter().any(|item| item["id"] == run))
}

fn valid_unsent(input: &Value) -> Option<Value> {
    let list = |field: &str| {
        input[field]
            .as_array()
            .filter(|items| items.iter().all(Value::is_string))
    };
    let (steering, follow_up) = (list("steering")?, list("followUp")?);
    if steering.is_empty() && follow_up.is_empty() {
        return None;
    }
    Some(json!({"steering":steering,"followUp":follow_up}))
}

pub(super) fn request(
    api: &Service,
    endpoint: &Endpoint,
    path: &str,
    body: &Value,
) -> Result<Value, String> {
    decode(api.request(endpoint, Method::POST, path, Some(body))?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stop_receipts_must_name_the_requested_task_and_run() {
        let reply = json!({"task":{"id":"task","runs":[{"id":"run"}]}});
        assert!(matches_run(&reply, "task", "run"));
        assert!(!matches_run(&reply, "other", "run"));
        assert!(!matches_run(&reply, "task", "other"));
        assert!(!matches_run(&json!({"task":{"id":"task"}}), "task", "run"));
    }

    #[test]
    fn stop_proofs_reject_stale_endpoint_pairing_and_authorization_generation() {
        let endpoint = Endpoint::new("http://127.0.0.1:31", "fixture", "service-a", 1).unwrap();
        let other = Endpoint::new("http://127.0.0.1:31", "fixture", "service-a", 2).unwrap();
        let (tx, _) = std::sync::mpsc::sync_channel(1);
        let publisher = super::super::super::BrowserIdentity {
            label: "Test browser",
            vendor: "fixture",
            fingerprint: "a".repeat(64),
        };
        let dir = tempfile::tempdir().unwrap();
        let mut store = super::super::Store::at(dir.path().to_owned()).unwrap();
        store
            .pair("install", &publisher, super::super::now())
            .unwrap();
        let mut state = Inner {
            store: Some(store),
            hosts: ("failed", Vec::new()),
            folder: Default::default(),
            profiles: std::collections::BTreeMap::from([(
                "install".into(),
                super::super::Profile {
                    id: "selected-peer".into(),
                    browser: "Test browser",
                    publisher,
                    process: Arc::new(
                        super::super::super::local_process(std::process::id()).unwrap(),
                    ),
                    build: None,
                    paired: true,
                    capture_supported: true,
                    scroll_supported: false,
                    tx,
                    confirmation: None,
                },
            )]),
            prompts: Default::default(),
            cooldown: None,
            refresh_generation: 0,
            runs: Default::default(),
            renewals: Default::default(),
            authorization_generation: 3,
        };
        let mut proof = StopProof {
            task: "task".into(),
            run: "run".into(),
            install: "install".into(),
            connection: "selected-peer".into(),
            endpoint: endpoint.clone(),
            generation: 3,
            until: Instant::now() + STOP_WINDOW,
        };
        assert!(proof.alive(&state, None));
        assert!(proof.alive(&state, Some(&endpoint)));
        assert!(!proof.alive(&state, Some(&other)));
        let mut intent = StopIntent::new(proof.clone());
        assert!(in_flight(&mut state, &proof, 1).is_none());
        intent.attempts = 1;
        state.runs.stops.insert(proof.run.clone(), intent);
        assert!(in_flight(&mut state, &proof, 1).is_none());
        state.runs.stops.get_mut(&proof.run).unwrap().in_flight = true;
        assert!(in_flight(&mut state, &proof, 1).is_some());
        assert!(in_flight(&mut state, &proof, 2).is_none());
        let mut wrong = proof.clone();
        wrong.task = "other-task".into();
        assert!(in_flight(&mut state, &wrong, 1).is_none());
        state.runs.stops.remove(&proof.run);
        assert!(in_flight(&mut state, &proof, 1).is_none());
        state.authorization_generation += 1;
        assert!(!proof.alive(&state, Some(&endpoint)));
        state.authorization_generation -= 1;

        let paired_store = state.store.take();
        assert!(!proof.alive(&state, Some(&endpoint)), "unavailable store");
        state.store = Some(super::super::Store::at(dir.path().join("empty")).unwrap());
        state.profiles.get_mut("install").unwrap().paired = false;
        assert!(
            !proof.alive(&state, Some(&endpoint)),
            "first pairing required"
        );
        state.store = paired_store;
        assert!(
            !proof.alive(&state, Some(&endpoint)),
            "live pairing not confirmed"
        );
        state.profiles.get_mut("install").unwrap().paired = true;
        assert!(proof.alive(&state, Some(&endpoint)));

        proof.until = Instant::now();
        assert!(
            !proof.alive(&state, Some(&endpoint)),
            "authorization expired"
        );
        proof.until = Instant::now() + STOP_WINDOW;
        let old_publisher = state.profiles["install"].publisher.clone();
        let mut replacement = old_publisher.clone();
        replacement.fingerprint = "b".repeat(64);
        state
            .store
            .as_mut()
            .unwrap()
            .rotate(&replacement, &old_publisher.fingerprint)
            .unwrap();
        assert!(
            !proof.alive(&state, Some(&endpoint)),
            "old publisher revoked"
        );
    }

    #[test]
    fn accepts_only_nonempty_exactly_typed_run_queue_receipts() {
        assert!(valid_unsent(&json!({"steering":[],"followUp":[]})).is_none());
        assert!(valid_unsent(&json!({"steering":[42],"followUp":[]})).is_none());
        assert!(valid_unsent(&json!({"followUp":["unfinished"]})).is_none());
        assert_eq!(
            valid_unsent(&json!({"steering":[],"followUp":["unfinished"]})),
            Some(json!({"steering":[],"followUp":["unfinished"]}))
        );
    }
}
