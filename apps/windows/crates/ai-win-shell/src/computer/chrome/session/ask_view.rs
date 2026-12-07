mod activity;
mod fetch;

#[cfg(test)]
mod tests;

use ai_win_chrome_host::k2::{K2OutboundFrame, RunResult, RunResultState, RunStatus, RunView};
use ai_win_relay::Endpoint;
use serde_json::Value;
use std::{
    collections::{BTreeMap, VecDeque},
    time::{Duration, Instant},
};

use super::{Profile, valid_id};
pub(super) use fetch::{Fetch, Fetched};

const MAX_RUNS: usize = 8;
const KEEP_TERMINAL: Duration = Duration::from_secs(30 * 60);
const MAX_TEXT: usize = 2_000;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct Owner {
    vendor: &'static str,
    publisher: String,
}

impl Owner {
    pub fn of(profile: &Profile) -> Self {
        Self {
            vendor: profile.publisher.vendor,
            publisher: profile.publisher.fingerprint.clone(),
        }
    }

    pub fn matches(&self, profile: &Profile) -> bool {
        profile.paired
            && self.vendor == profile.publisher.vendor
            && self.publisher == profile.publisher.fingerprint
    }
    pub fn paired_with(&self, store: Option<&super::Store>, install: &str) -> bool {
        store.is_some_and(|store| {
            store.publisher(self.vendor) == Some(self.publisher.as_str())
                && store.entries().contains_key(install)
        })
    }
}

#[derive(Default)]
pub(super) struct Asks {
    rows: BTreeMap<String, VecDeque<Asked>>,
    generation: Option<u64>,
    last_generation: Option<u64>,
    cursor: Option<(Endpoint, u64, u64)>,
    in_flight: Option<Fetch>,
    sent: BTreeMap<String, (String, Vec<RunView>)>,
}

#[derive(Debug)]
pub(super) struct Asked {
    pub owner: Owner,
    pub endpoint: Endpoint,
    pub task: String,
    pub run: String,
    pub request: String,
    prompt: String,
    title: String,
    phase: Phase,
    reply: Option<RunResult>,
    terminal_at: Option<Instant>,
    hidden: bool,
    revision: u64,
    next_read: Instant,
    answer_attempts: u8,
    observed_generation: Option<u64>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Phase {
    Working,
    Attention,
    Stopping,
    Done,
    Stopped,
    Failed,
}

impl Phase {
    fn read(status: &str, attention: bool) -> Option<Self> {
        Some(match status {
            "queued" | "running" if attention => Self::Attention,
            "queued" | "running" => Self::Working,
            "awaiting_input" | "awaiting_confirmation" => Self::Attention,
            "stopping" => Self::Stopping,
            "completed" => Self::Done,
            "stopped" | "cancelled" => Self::Stopped,
            "failed" | "interrupted" | "unknown" => Self::Failed,
            _ => return None,
        })
    }

    fn terminal(self) -> bool {
        matches!(self, Self::Done | Self::Stopped | Self::Failed)
    }

    fn status(self) -> RunStatus {
        match self {
            Self::Working => RunStatus::Working,
            Self::Attention => RunStatus::Attention,
            Self::Stopping => RunStatus::Stopping,
            Self::Done => RunStatus::Done,
            Self::Stopped => RunStatus::Stopped,
            Self::Failed => RunStatus::Failed,
        }
    }
}

impl Asked {
    pub fn accepted(
        task: &str,
        run: &str,
        request: &str,
        prompt: &str,
        owner: Owner,
        endpoint: Endpoint,
    ) -> Self {
        Self {
            task: task.into(),
            run: run.into(),
            request: request.into(),
            prompt: clip(prompt).0,
            owner,
            endpoint,
            title: "Atd for Chrome".into(),
            // The service accepts a new run only after committing its queued ledger row.
            phase: Phase::Working,
            reply: None,
            terminal_at: None,
            hidden: false,
            revision: 0,
            next_read: Instant::now(),
            answer_attempts: 0,
            observed_generation: None,
        }
    }

    pub fn acceptance(&self) -> K2OutboundFrame {
        K2OutboundFrame::AskAccepted {
            request_id: self.request.clone(),
            task_id: self.task.clone(),
            run_id: self.run.clone(),
        }
    }

    pub fn terminal(&self) -> bool {
        self.phase.terminal()
    }

    fn visible(&self) -> bool {
        !self.hidden
            && self
                .terminal_at
                .is_none_or(|at| at.elapsed() < KEEP_TERMINAL)
    }

    fn display(&self, connected: bool, tab: Option<u64>) -> RunView {
        let status = if connected || self.terminal() {
            self.phase.status()
        } else {
            RunStatus::Disconnected
        };
        RunView {
            task_id: self.task.clone(),
            run_id: self.run.clone(),
            title: self.title.clone(),
            prompt: Some(self.prompt.clone()),
            status,
            step: None,
            tabs: tab.into_iter().collect(),
            focus_tab_id: None,
            requests: Vec::new(),
            result: self.reply.clone(),
            problem: None,
            from_extension: true,
        }
    }
}

impl Asks {
    pub fn forget(&mut self, install: &str) {
        self.rows.remove(install);
        self.sent.remove(install);
    }

    pub fn accept(&mut self, install: &str, mut row: Asked) -> bool {
        row.observed_generation = self.generation;
        let rows = self.rows.entry(install.into()).or_default();
        if rows
            .iter()
            .any(|old| old.run == row.run || old.request == row.request)
        {
            return false;
        }
        while rows.len() >= MAX_RUNS {
            let Some(oldest) = rows
                .iter()
                .rposition(|old| old.terminal() || old.endpoint != row.endpoint)
            else {
                return false;
            };
            rows.remove(oldest);
        }
        rows.push_front(row);
        true
    }

    pub fn request(
        &self,
        install: &str,
        request: &str,
        profile: &Profile,
        ep: &Endpoint,
    ) -> Option<&Asked> {
        self.rows
            .get(install)?
            .iter()
            .find(|row| row.request == request && row.owner.matches(profile) && row.endpoint == *ep)
    }

    pub fn may_submit(
        &self,
        install: &str,
        task: Option<&str>,
        profile: &Profile,
        ep: &Endpoint,
    ) -> bool {
        let rows = self
            .rows
            .get(install)
            .into_iter()
            .flatten()
            .filter(|row| row.owner.matches(profile) && row.endpoint == *ep);
        if rows.clone().any(|row| !row.terminal()) {
            return false;
        }
        task.is_none_or(|task| {
            rows.into_iter()
                .find(|row| row.task == task)
                .is_some_and(|row| row.visible() && row.terminal())
        })
    }

    pub fn shows_task(&self, install: &str, task: &str, profile: &Profile, ep: &Endpoint) -> bool {
        self.rows.get(install).into_iter().flatten().any(|row| {
            row.task == task && row.visible() && row.owner.matches(profile) && row.endpoint == *ep
        })
    }

    pub fn run(
        &self,
        install: &str,
        run: &str,
        profile: &Profile,
        ep: &Endpoint,
    ) -> Option<&Asked> {
        self.rows
            .get(install)?
            .iter()
            .find(|row| row.run == run && row.owner.matches(profile) && row.endpoint == *ep)
    }

    pub fn dismiss(&mut self, install: &str, task: &str, run: &str, owner: &Owner) {
        if let Some(row) = self
            .rows
            .get_mut(install)
            .into_iter()
            .flatten()
            .find(|row| row.task == task && row.run == run && &row.owner == owner && row.terminal())
        {
            row.hidden = true;
        }
    }

    pub fn changed(&self, install: &str, connection: &str, views: &[RunView]) -> bool {
        self.sent
            .get(install)
            .is_none_or(|(prior, rows)| prior != connection || rows != views)
    }

    pub fn delivered(&mut self, install: &str, connection: String, views: Vec<RunView>) {
        self.sent.insert(install.into(), (connection, views));
    }

    pub fn views(
        &self,
        install: &str,
        profile: &Profile,
        endpoint: Option<&Endpoint>,
        tab: impl Fn(&str) -> Option<u64>,
    ) -> Vec<RunView> {
        self.rows
            .get(install)
            .into_iter()
            .flatten()
            .filter(|row| row.owner.matches(profile) && row.visible())
            .filter(|row| endpoint.is_none_or(|current| current == &row.endpoint))
            .map(|row| {
                let connected = self.generation.is_some()
                    && row.observed_generation == self.generation
                    && endpoint == Some(&row.endpoint);
                row.display(
                    connected,
                    (!row.terminal() && connected)
                        .then(|| tab(&row.run))
                        .flatten(),
                )
            })
            .collect()
    }
}

fn clip(text: &str) -> (String, bool) {
    let mut units = 0;
    let mut end = text.len();
    for (index, character) in text.char_indices() {
        units += character.len_utf16();
        if units > MAX_TEXT {
            end = index;
            break;
        }
    }
    (text[..end].to_owned(), end < text.len())
}
