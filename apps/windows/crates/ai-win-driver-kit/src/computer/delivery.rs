//! Native step delivery and foreground disturbance tracking built on [`ActionOutcome`].

pub use super::action_outcome::{ActionOutcome, ActionResult, Verification};
use crate::{DriverFailure, DriverFrontmostCheck};
use serde_json::{Value, json};

#[derive(Clone, Debug, Default)]
pub struct Delivery {
    outcome: ActionOutcome,
}

impl Delivery {
    pub fn record(&mut self, step: &Value, confirmed: bool) {
        let is_scroll = step["kind"].as_str() == Some("scroll");
        let business = !is_scroll && super::planner::is_business(step);
        let writes = !is_scroll && !business;
        self.outcome.record_step(business, writes, confirmed);
    }

    pub fn completed_read(&mut self) {
        self.outcome.record_completed_read();
    }

    pub fn action_result(
        &self,
        action_id: impl Into<String>,
        verification: Verification,
        stopped: bool,
    ) -> ActionResult {
        self.outcome.build(action_id, verification, stopped)
    }

    pub fn result(&self, action: &Value, verification: Verification, stopped: bool) -> Value {
        let id = action["actionId"].as_str().unwrap_or_default();
        let mut value = self.action_result(id, verification, stopped).to_value();
        if let Some(id_val) = action.get("actionId")
            && !id_val.is_string()
        {
            value["actionId"] = id_val.clone();
        }
        value
    }
}

#[derive(Clone, Debug, Default)]
pub struct Attention {
    pub used_foreground: bool,
    pub evidence: Vec<Value>,
    pub disturbances: Vec<Value>,
}

impl Attention {
    pub fn end_failure(
        &mut self,
        delivery: &mut Delivery,
        step: &Value,
        failure: &DriverFailure,
        foreground: bool,
    ) -> Option<Value> {
        if failure.may_have_dispatched {
            delivery.record(step, false);
            self.used_foreground |= foreground;
        }
        let trace = failure.foreground.as_ref()?;
        let changed = self.record(&trace.frontmost, trace.user_window_restored, foreground);
        let message = if trace.pointer_moved == Some(true) {
            self.used_foreground = true;
            self.disturbances.push(json!({
                "kind": "pointer",
                "attribution": "agent",
                "repaired": false,
                "detail": "Atd moved the pointer before the selected click stopped.",
            }));
            "Atd moved the pointer and did not restore it. The action stopped."
        } else if changed && foreground && trace.frontmost.target_raised {
            "Atd activated the selected window and could not restore the previous foreground."
        } else {
            return None;
        };
        Some(json!({"code": "disturbed", "message": message}))
    }

    pub fn record(
        &mut self,
        frontmost: &DriverFrontmostCheck,
        restored: Option<bool>,
        foreground: bool,
    ) -> bool {
        let changed = frontmost
            .frontmost_pid_before
            .zip(frontmost.frontmost_pid_after)
            .is_some_and(|(before, after)| before != after);
        if foreground && frontmost.target_raised {
            self.used_foreground = true;
            let summary = match restored {
                Some(true) => "Atd activated the selected window and restored the original window.",
                Some(false) => {
                    "Atd activated the selected window. The original window was not restored."
                }
                None => "Atd activated the selected window.",
            };
            if !self
                .evidence
                .iter()
                .any(|entry| entry["summary"] == summary)
            {
                self.evidence
                    .push(json!({"kind": "value", "summary": summary}));
            }
        }
        let disturbed = if foreground {
            frontmost.target_raised && (restored == Some(false) || changed)
        } else {
            frontmost.target_raised || changed
        };
        if disturbed {
            self.disturbances.push(json!({
                "kind": "activation",
                "attribution": if foreground && frontmost.target_raised { "agent" } else { "unknown" },
                "repaired": false,
                "detail": "The foreground window changed during delivery.",
            }));
        }
        disturbed
    }
}
