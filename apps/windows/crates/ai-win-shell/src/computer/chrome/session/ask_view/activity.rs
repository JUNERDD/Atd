use super::{
    Asked, Asks, Duration, Endpoint, Instant, Phase, RunResult, RunResultState, Value, clip,
    valid_id,
};

pub(super) const READ_AGAIN: Duration = Duration::from_secs(3);

impl Asks {
    pub(in super::super) fn control_generation(&self) -> Option<u64> {
        self.generation
    }

    pub(crate) fn connection(&mut self, generation: u64, connected: bool) -> bool {
        if connected {
            if self
                .last_generation
                .is_some_and(|current| generation <= current)
            {
                return false;
            }
            self.generation = Some(generation);
            self.last_generation = Some(generation);
        } else if self.generation == Some(generation) {
            self.generation = None;
        } else {
            return false;
        }
        self.cursor = None;
        true
    }

    pub fn apply_activity(
        &mut self,
        ep: &Endpoint,
        generation: u64,
        snapshot: &Value,
    ) -> Vec<String> {
        let Some((epoch, rev)) = snapshot["epoch"]
            .as_u64()
            .zip(snapshot["revision"].as_u64())
        else {
            return Vec::new();
        };
        if self.generation != Some(generation)
            || snapshot["serviceId"] != ep.service_id()
            || self
                .cursor
                .as_ref()
                .is_some_and(|(known, e, r)| known == ep && (*e != epoch || *r >= rev))
        {
            return Vec::new();
        }
        let Some(activity) = snapshot["runs"].as_array() else {
            return Vec::new();
        };
        self.cursor = Some((ep.clone(), epoch, rev));
        let mut ended = Vec::new();
        for row in self
            .rows
            .values_mut()
            .flatten()
            .filter(|row| row.endpoint == *ep && !row.terminal())
        {
            let mut matching = activity
                .iter()
                .filter(|item| item["taskId"] == row.task && item["runId"] == row.run);
            let Some(current) = matching.next() else {
                continue;
            };
            if matching.next().is_none() && row.activity(current) {
                row.observed_generation = Some(generation);
                if row.terminal() {
                    ended.push(row.run.clone());
                }
            }
        }
        ended
    }
}

impl Asked {
    fn activity(&mut self, row: &Value) -> bool {
        let Some(phase) = row["status"].as_str().and_then(|status| {
            Phase::read(
                status,
                row["requests"]
                    .as_array()
                    .is_some_and(|items| !items.is_empty()),
            )
        }) else {
            return false;
        };
        self.set_phase(phase, row["title"].as_str());
        if phase.terminal() {
            return true;
        }
        let step = row["step"].as_str();
        if let Some(text) = row["reply"]["text"]
            .as_str()
            .filter(|text| !text.is_empty())
        {
            let style = if matches!(step, None | Some("responding")) {
                RunResultState::Writing
            } else {
                RunResultState::Paused
            };
            self.set_reply(text, row["reply"]["clipped"] == true, Some(style));
        }
        true
    }

    pub(super) fn set_phase(&mut self, phase: Phase, title: Option<&str>) {
        self.revision = self.revision.wrapping_add(1);
        self.next_read = Instant::now() + READ_AGAIN;
        if let Some(title) = title.filter(|title| !title.is_empty()) {
            self.title = clip(title).0;
        }
        self.phase = phase;
        if phase.terminal() {
            self.terminal_at.get_or_insert_with(Instant::now);
            self.next_read = Instant::now();
            if phase != Phase::Done {
                self.reply = None;
            } else if let Some(reply) = self.reply.as_mut() {
                reply.state = None;
            }
        }
    }

    pub(super) fn set_reply(
        &mut self,
        message: &str,
        clipped: bool,
        state: Option<RunResultState>,
    ) {
        let (text, cut) = clip(message);
        self.reply = Some(RunResult {
            text,
            clipped: clipped || cut,
            state,
        });
    }
}

pub(super) fn exact_ledger_run<'a>(task: &'a Value, task_id: &str, run: &str) -> Option<&'a Value> {
    if task["id"] != task_id || !valid_id(task_id) || !valid_id(run) {
        return None;
    }
    let mut runs = task["runs"]
        .as_array()?
        .iter()
        .filter(|row| row["id"] == run);
    let match_run = runs.next()?;
    runs.next().is_none().then_some(match_run)
}
