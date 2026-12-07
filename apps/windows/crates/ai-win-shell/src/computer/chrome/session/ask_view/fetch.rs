use super::{
    Asked, Asks, Endpoint, Instant, Owner, Phase, Value,
    activity::{READ_AGAIN, exact_ledger_run},
};
use crate::capabilities::client::{Service, decode};
use reqwest::Method;

const MAX_ANSWER_READS: u8 = 3;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Fetch {
    install: String,
    owner: Owner,
    endpoint: Endpoint,
    task: String,
    run: String,
    revision: u64,
    answer: bool,
}

enum Read {
    Summary(Value),
    Snapshot(Value),
}

pub(crate) struct Fetched(Option<Read>);

impl Fetch {
    pub(crate) fn read(&self, api: &Service) -> Fetched {
        if self.answer
            && let Some(data) = self.get(api, "snapshot")
        {
            return Fetched(Some(Read::Snapshot(data)));
        }
        Fetched(self.get(api, "summary").map(Read::Summary))
    }

    fn get(&self, api: &Service, suffix: &str) -> Option<Value> {
        // task comes only from the verified submit response, validated as a single identifier.
        let route = format!("/v1/tasks/{}/{suffix}", self.task);
        let response = api
            .request(&self.endpoint, Method::GET, &route, None)
            .ok()?;
        decode(response).ok()
    }

    pub(crate) fn matches(&self, install: &str, owner: &Owner, endpoint: &Endpoint) -> bool {
        self.install == install && self.owner == *owner && self.endpoint == *endpoint
    }
}

impl Asks {
    pub(crate) fn next_fetch(
        &mut self,
        ep: &Endpoint,
        allowed: impl Fn(&str, &Owner) -> bool,
    ) -> Option<Fetch> {
        if self.in_flight.is_some() {
            return None;
        }
        let (install, row) = self.rows.iter().find_map(|(install, rows)| {
            rows.iter()
                .find(|row| {
                    row.endpoint == *ep
                        && row.visible()
                        && row.next_read <= Instant::now()
                        && (!row.terminal()
                            || (row.phase == Phase::Done && row.answer_attempts < MAX_ANSWER_READS))
                        && allowed(install, &row.owner)
                })
                .map(|row| (install, row))
        })?;
        let fetch = Fetch {
            install: install.clone(),
            owner: row.owner.clone(),
            endpoint: ep.clone(),
            task: row.task.clone(),
            run: row.run.clone(),
            revision: row.revision,
            answer: row.phase == Phase::Done,
        };
        self.in_flight = Some(fetch.clone());
        Some(fetch)
    }

    pub(crate) fn finish_fetch(
        &mut self,
        fetch: Fetch,
        data: Fetched,
        allowed: bool,
    ) -> Option<String> {
        if self.in_flight.as_ref() != Some(&fetch) {
            return None;
        }
        self.in_flight = None;
        let row = self.rows.get_mut(&fetch.install)?.iter_mut().find(|row| {
            row.run == fetch.run
                && row.task == fetch.task
                && row.revision == fetch.revision
                && row.endpoint == fetch.endpoint
                && row.owner == fetch.owner
        })?;
        row.next_read = Instant::now() + READ_AGAIN;
        if !allowed {
            return None;
        }
        if fetch.answer {
            row.answer_attempts += 1;
        }
        let ended = match data.0? {
            Read::Summary(data) => {
                let ended = row.summary(&data["summary"])?;
                row.observed_generation = self.generation;
                ended
            }
            Read::Snapshot(data) => {
                if row.answer(&data["snapshot"]) {
                    row.answer_attempts = MAX_ANSWER_READS;
                }
                false
            }
        };
        ended.then_some(fetch.run)
    }
}

impl Asked {
    fn summary(&mut self, summary: &Value) -> Option<bool> {
        let task = &summary["task"];
        let run = exact_ledger_run(task, &self.task, &self.run)?;
        let phase = Phase::read(run["status"].as_str()?, false)?;
        let ended = !self.terminal() && phase.terminal();
        if !self.terminal() {
            self.set_phase(phase, task["title"].as_str());
        }
        if self.phase == Phase::Done
            && self.reply.is_none()
            && let Some(preview) = run["answerPreview"]
                .as_str()
                .filter(|text| !text.is_empty())
        {
            self.set_reply(preview, true, None);
        }
        Some(ended)
    }

    fn answer(&mut self, snapshot: &Value) -> bool {
        let Some(run) = exact_ledger_run(&snapshot["task"], &self.task, &self.run) else {
            return false;
        };
        if self.phase != Phase::Done || run["status"] != "completed" {
            return false;
        }
        let Some(blocks) = snapshot["blocks"].as_array() else {
            return false;
        };
        let reply = blocks.iter().rev().find_map(|block| {
            (block["runId"] == self.run
                && block["kind"] == "assistant"
                && block["streaming"] == false)
                .then(|| block["text"].as_str().filter(|text| !text.is_empty()))
                .flatten()
        });
        let Some(reply) = reply else {
            return false;
        };
        self.set_reply(reply, false, None);
        true
    }
}
