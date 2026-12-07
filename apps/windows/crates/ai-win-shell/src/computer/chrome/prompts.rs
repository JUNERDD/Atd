use super::session::{Channel, stops::StopProof};
use ai_win_core::capabilities::surfaces::{DocumentToken, RendererSurface};
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    time::{Duration, Instant},
};

use crate::app::module_windows::ModuleWindows;

const PENDING_TIME: Duration = Duration::from_secs(30);

#[derive(Default)]
pub struct Pending {
    events: VecDeque<Event>,
    delivered: VecDeque<String>,
}

struct Event {
    name: &'static str,
    proof: Option<StopProof>,
    payload: Value,
    until: Instant,
}

impl Pending {
    pub fn open(&mut self, task: String) {
        self.events.retain(|entry| entry.name != "task.open");
        self.push(Event {
            name: "task.open",
            payload: json!({"taskId":task}),
            proof: None,
            until: Instant::now() + PENDING_TIME,
        });
    }

    pub fn withdraw(&mut self, proof: StopProof, unsent: Value) {
        if self.delivered.contains(&proof.run)
            || self
                .events
                .iter()
                .any(|event| event.proof.as_ref().is_some_and(|old| old.run == proof.run))
        {
            return;
        }
        self.push(Event {
            name: "task.queueWithdrawn",
            payload: json!({"taskId":proof.task,"runId":proof.run,"unsent":unsent}),
            proof: Some(proof),
            until: Instant::now() + PENDING_TIME,
        });
    }

    fn push(&mut self, event: Event) {
        if self.events.len() == 16 {
            self.events.pop_front();
        }
        self.events.push_back(event);
    }

    pub fn deliver(
        &mut self,
        windows: &ModuleWindows,
        channel: &Channel,
        shown: Option<&(DocumentToken, String)>,
    ) {
        let document = windows.document(RendererSurface::Panel);
        let pending = &mut self.delivered;
        let now = Instant::now();
        self.events.retain(|event| {
            if now >= event.until {
                return false;
            }
            if let Some(proof) = &event.proof {
                if !channel.validates_stop(proof) {
                    return false;
                }
                if !shown
                    .is_some_and(|(token, task)| Some(*token) == document && task == &proof.task)
                {
                    return true;
                }
            }
            let Some(document) = document else {
                return true;
            };
            if windows
                .send(document, event.name, event.payload.clone())
                .is_err()
            {
                return true;
            }
            if let Some(proof) = &event.proof {
                if pending.len() == 64 {
                    pending.pop_front();
                }
                pending.push_back(proof.run.clone());
            }
            false
        });
    }
}
