use serde_json::{Value, json};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Verification {
    Absent,
    Held,
    Unmet,
    Failed,
}

#[derive(Default)]
pub(super) struct Delivery {
    completed: usize,
    confirmed: usize,
    unknown: bool,
    non_business: bool,
    business: bool,
}

impl Delivery {
    pub(super) fn record(&mut self, step: &Value, confirmed: bool) {
        if confirmed {
            self.completed += 1;
            self.confirmed += 1;
        } else {
            self.unknown = true;
        }
        match step["kind"].as_str() {
            Some("scroll") => {}
            _ if super::planner::is_business(step) => self.business = true,
            // The planner accepts only unmodified navigation keys and non-control text.
            _ => self.non_business = true,
        }
    }

    pub(super) fn completed_read(&mut self) {
        self.completed += 1;
    }

    pub(super) fn result(
        &self,
        action: &Value,
        verification: Verification,
        stopped: bool,
    ) -> Value {
        let dispatch = if self.unknown {
            "dispatched"
        } else if self.confirmed == 0 {
            "not_dispatched"
        } else {
            "settled"
        };
        let writes = self.non_business || self.business;
        let effect = match (writes, self.unknown, stopped, verification) {
            (_, false, false, Verification::Held) => "verified",
            (false, _, _, _) => "none",
            (true, true, _, _) => "unknown",
            (true, false, _, Verification::Unmet) | (true, false, true, Verification::Absent) => {
                "partial"
            }
            _ => "unknown",
        };
        let retry = if self.business {
            "never"
        } else if self.non_business {
            "after_review"
        } else {
            "safe"
        };
        json!({"actionId":action["actionId"],"dispatch":dispatch,"effect":effect,"retry":retry,
            "completedSteps":self.completed,"evidence":[]})
    }
}

#[derive(Default)]
pub(super) struct Attention {
    pub used_foreground: bool,
    pub evidence: Vec<Value>,
    pub disturbances: Vec<Value>,
}

impl Attention {
    pub(super) fn end_failure(
        &mut self,
        delivery: &mut Delivery,
        step: &Value,
        failure: &ai_win_driver_kit::DriverFailure,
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
            self.disturbances.push(
                json!({"kind":"pointer","attribution":"agent","repaired":false,
                "detail":"Atd moved the pointer before the selected click stopped."}),
            );
            "Atd moved the pointer and did not restore it. The action stopped."
        } else if changed && foreground && trace.frontmost.target_raised {
            "Atd activated the selected window and could not restore the previous foreground."
        } else {
            return None;
        };
        Some(json!({"code":"disturbed","message":message}))
    }

    pub(super) fn record(
        &mut self,
        frontmost: &ai_win_driver_kit::DriverFrontmostCheck,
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
                    .push(json!({"kind":"value","summary":summary}));
            }
        }
        let disturbed = if foreground {
            frontmost.target_raised && (restored == Some(false) || changed)
        } else {
            frontmost.target_raised || changed
        };
        if disturbed {
            self.disturbances.push(json!({"kind":"activation",
                "attribution":if foreground && frontmost.target_raised {"agent"} else {"unknown"},
                "repaired":false,"detail":"The foreground window changed during delivery."}));
        }
        disturbed
    }
}
