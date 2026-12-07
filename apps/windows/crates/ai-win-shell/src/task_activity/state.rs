mod render;
use super::{
    Controller, PANEL, View,
    model::{Action, Page, Proof, RunKey, can_stop, terminal},
    worker::{Job, Operation, Outcome},
};
use crate::app::module_windows::overlays::Position;
use ai_win_core::{
    bridge::generated::task_activity::TaskActivitySnapshotWire as Snapshot,
    capabilities::surfaces::DocumentToken,
};
use ai_win_relay::{Endpoint, control_stream::ControlReply};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    time::{Duration, Instant},
};

const STOP_WAIT: Duration = Duration::from_secs(8);
const MAX_DRAFTS: usize = 8;

pub(super) struct ServiceState {
    endpoint: Endpoint,
    reply: ControlReply,
    snapshot: Snapshot,
}

#[derive(Default)]
pub(super) struct State {
    pub service: Option<ServiceState>,
    pub shown: Option<String>,
    read: HashSet<RunKey>,
    answered: HashSet<Proof>,
    stopping: HashMap<RunKey, Instant>,
    pending: Option<Operation>,
    drafts: VecDeque<(RunKey, Value)>,
    note: Option<&'static str>,
}

impl Controller {
    pub(super) fn disconnected(&self) {
        let mut state = self.state.borrow_mut();
        state.service.take();
        state.reset();
    }

    pub(super) fn receive(&self, snapshot: Snapshot, endpoint: Endpoint, reply: &ControlReply) {
        let mut state = self.state.borrow_mut();
        if let Some(previous) = &state.service {
            let same_epoch =
                previous.endpoint == endpoint && previous.snapshot.epoch == snapshot.epoch;
            if same_epoch && previous.snapshot.revision.0.0 > snapshot.revision.0.0 {
                return;
            }
            if !same_epoch || previous.reply.generation() != reply.generation() {
                state.reset();
            }
        }
        state.stopping.retain(|key, _| {
            snapshot
                .runs
                .iter()
                .any(|run| key.matches(run) && !terminal(run.status))
        });
        state
            .read
            .retain(|key| snapshot.runs.iter().any(|run| key.matches(run)));
        state
            .answered
            .retain(|proof| proof.find(&snapshot).is_some());
        state.service = Some(ServiceState {
            endpoint,
            reply: reply.clone(),
            snapshot,
        });
    }

    pub(super) fn open(&self, document: DocumentToken) -> Result<(), String> {
        if self.windows.document(PANEL) != Some(document) {
            return Err("Task activity owner changed.".into());
        }
        if self
            .view
            .borrow()
            .as_ref()
            .is_some_and(|view| view.document == document)
        {
            self.close();
            return Ok(());
        }
        self.close();
        let overlay = self.windows.overlay(document, Position::Right)?;
        self.view.replace(Some(View {
            document,
            overlay,
            page: Page::Overview,
            actions: Vec::new(),
            last: None,
        }));
        self.render();
        Ok(())
    }

    pub(super) fn close(&self) {
        if let Some(view) = self.view.take() {
            view.overlay.hide();
        }
    }

    pub(super) fn tick(&self) {
        self.settle();
        self.observe_panel();
        let submission = {
            let view = self.view.borrow();
            view.as_ref().and_then(|view| {
                let (index, text) = view.overlay.take_submission()?;
                let action = view.actions.get(index)?.clone();
                Some((view.document, action, text))
            })
        };
        if let Some((document, action, text)) = submission
            && Some(document) == self.windows.document(PANEL)
        {
            self.action(action, text.as_deref());
        }
        self.render();
    }

    fn observe_panel(&self) {
        let mut state = self.state.borrow_mut();
        if self.windows.owner(PANEL).is_ok_and(|panel| panel.visible)
            && let (Some(task), Some(service)) = (state.shown.as_ref(), state.service.as_ref())
        {
            let read: Vec<_> = service
                .snapshot
                .runs
                .iter()
                .filter(|run| run.task_id.0 == *task && terminal(run.status))
                .map(RunKey::of)
                .collect();
            state.read.extend(read);
        }
        let Some(document) = self.windows.document(PANEL) else {
            return;
        };
        if state.online(self.relay.endpoint().as_ref()) {
            while let Some((key, unsent)) = state.drafts.front() {
                if self
                    .windows
                    .send(
                        document,
                        "task.queueWithdrawn",
                        json!({
                            "taskId": key.task, "runId": key.run, "unsent": unsent,
                        }),
                    )
                    .is_err()
                {
                    break;
                }
                state.drafts.pop_front();
            }
        }
    }

    fn action(&self, action: Action, text: Option<&str>) {
        match action {
            Action::Close => self.close(),
            Action::Browse(page) => {
                if let Some(view) = self.view.borrow_mut().as_mut() {
                    view.page = page;
                }
                self.state.borrow_mut().note = None;
            }
            Action::Open(key) => {
                let state = self.state.borrow();
                let exists = state.online(self.relay.endpoint().as_ref())
                    && state.service.as_ref().is_some_and(|service| {
                        service.snapshot.runs.iter().any(|run| key.matches(run))
                    });
                drop(state);
                if exists && self.windows.open_task(&key.task).is_ok() {
                    self.close();
                }
            }
            Action::Stop(key) => self.submit(Operation::Stop(key), None, None),
            Action::Respond(proof, decision) => {
                self.submit(Operation::Respond(proof), Some(&decision), text)
            }
        }
    }

    fn submit(
        &self,
        operation: Operation,
        decision: Option<&super::model::Decision>,
        text: Option<&str>,
    ) {
        let mut state = self.state.borrow_mut();
        if !state.online(self.relay.endpoint().as_ref()) || state.pending.is_some() {
            return;
        }
        let Some(service) = state.service.as_ref() else {
            return;
        };
        let body = match &operation {
            Operation::Stop(key) => service
                .snapshot
                .runs
                .iter()
                .any(|run| key.matches(run) && can_stop(run.status))
                .then(|| json!({})),
            Operation::Respond(proof) => {
                decision.and_then(|decision| proof.body(&service.snapshot, decision, text))
            }
        };
        let Some(body) = body else {
            state.note = Some("taskActivity.staleNote");
            return;
        };
        if self.worker.send(Job {
            endpoint: service.endpoint.clone(),
            connection: service.reply.clone(),
            operation: operation.clone(),
            body,
        }) {
            state.pending = Some(operation);
            state.note = None;
        } else {
            state.note = Some("taskActivity.answerFailed");
        }
    }

    fn settle(&self) {
        let mut state = self.state.borrow_mut();
        let endpoint = self.relay.endpoint();
        if !state.online(endpoint.as_ref()) {
            state.reset();
        }
        let before = state.stopping.len();
        state
            .stopping
            .retain(|_, deadline| *deadline > Instant::now());
        if state.stopping.len() != before {
            state.note = Some("taskActivity.stopPendingNote");
        }
        for result in self.worker.completed() {
            if !state.service.as_ref().is_some_and(|service| {
                service.reply.is_connected()
                    && service.reply.generation() == result.generation
                    && endpoint.as_ref() == Some(&result.endpoint)
            }) {
                continue;
            }
            if state.pending.as_ref() != Some(&result.operation) {
                continue;
            }
            state.pending = None;
            match (result.operation, result.outcome) {
                (Operation::Stop(key), Outcome::Stopped(unsent)) => {
                    let active = state.service.as_ref().is_some_and(|service| {
                        service
                            .snapshot
                            .runs
                            .iter()
                            .any(|run| key.matches(run) && !terminal(run.status))
                    });
                    if active {
                        state
                            .stopping
                            .insert(key.clone(), Instant::now() + STOP_WAIT);
                    }
                    if state.drafts.len() < MAX_DRAFTS
                        && ["steering", "followUp"].iter().any(|kind| {
                            unsent[*kind]
                                .as_array()
                                .is_some_and(|rows| !rows.is_empty())
                        })
                    {
                        state.drafts.push_back((key, unsent));
                    }
                }
                (Operation::Respond(proof), Outcome::Answered) => {
                    state.answered.insert(proof);
                }
                (Operation::Respond(proof), Outcome::Stale) => {
                    state.answered.insert(proof);
                    state.note = Some("taskActivity.staleNote");
                }
                (Operation::Stop(_), Outcome::Stale) => {
                    state.note = Some("taskActivity.stopPendingNote")
                }
                (Operation::Stop(_), _) => state.note = Some("taskActivity.stopPendingNote"),
                _ => state.note = Some("taskActivity.answerFailed"),
            }
        }
    }
}

impl State {
    fn online(&self, endpoint: Option<&Endpoint>) -> bool {
        self.service.as_ref().is_some_and(|service| {
            service.reply.is_connected() && endpoint == Some(&service.endpoint)
        })
    }

    fn reset(&mut self) {
        self.pending.take();
        self.stopping.clear();
        self.answered.clear();
        self.drafts.clear();
        self.read.clear();
        self.note = None;
    }
}
