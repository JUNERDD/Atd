//! Portable managed-browser multi-step action execution and outcome accounting.

use super::{
    BrowserClient, BrowserObservation, BrowserTool, check_worker_reply,
    locators::condition_for,
    page_snapshot,
    plan::{Step, plan_step, validate_postcondition, validate_step_shape},
    unsupported_action_error,
};
use crate::computer::{
    action_outcome::{ActionOutcome, DeliveryChannel, Verification},
    validation::error,
};
use serde_json::{Value, json};
use std::fmt;

pub const KINDS: [&str; 5] = ["navigate", "press", "scroll", "wait", "select"];
pub const EFFECTS: [&str; 5] = ["read", "navigate", "input", "click", "submit"];

pub fn capabilities() -> Vec<Value> {
    KINDS
        .iter()
        .map(|action| {
            let locate: &[&str] = if matches!(*action, "navigate" | "wait") {
                &[]
            } else {
                &["element", "semantic"]
            };
            let route: &[&str] = match *action {
                "navigate" | "press" => &["cdp"],
                "scroll" | "select" => &["script"],
                _ => &[],
            };
            json!({
                "action": action,
                "locate": locate,
                "delivery": ["background"],
                "routes": route,
                "verified": false
            })
        })
        .collect()
}

pub struct ActionTarget<'a> {
    pub page: &'a str,
    pub origins: &'a [String],
    pub observation: &'a mut Option<BrowserObservation>,
    pub allow_url: &'a dyn Fn(&str) -> Option<String>,
}

impl fmt::Debug for ActionTarget<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ActionTarget")
            .field("page", &self.page)
            .field("origins", &self.origins)
            .field("observation", &self.observation)
            .finish()
    }
}

pub fn act(
    client: &mut impl BrowserClient,
    target: ActionTarget<'_>,
    action: &Value,
    operation: &str,
    stopped: &dyn Fn() -> bool,
) -> Result<Value, Value> {
    if !action["surfaceRefId"].is_null() {
        return Err(error(
            "unsupported",
            "The browser acts only on its authorized page",
        ));
    }
    let id = action["actionId"]
        .as_str()
        .ok_or_else(unsupported_action_error)?;
    let steps = action["steps"]
        .as_array()
        .filter(|values| !values.is_empty() && values.len() <= 12)
        .ok_or_else(unsupported_action_error)?;
    let initial = target
        .observation
        .as_ref()
        .filter(|record| action["observationRefId"] == record.id)
        .ok_or_else(|| {
            error(
                "staleObservation",
                "Observe the authorized browser page again",
            )
        })?
        .clone();
    let base = json!({
        "pageId": target.page,
        "allowedOrigins": target.origins,
        "operationId": operation
    });
    let expected = action.get("postcondition");
    let business = steps.iter().any(|step| step["kind"] == "press");
    let expected_press_text =
        validate_postcondition(expected, &initial, business, target.allow_url)?;
    for step in steps {
        validate_step_shape(step, target.allow_url, expected_press_text)?;
    }
    let mut first_step = Some(plan_step(
        &steps[0],
        &initial,
        &base,
        expected_press_text,
        target.allow_url,
        true,
    )?);

    let url_in_scope = |url: &str| (target.allow_url)(url).is_some();
    let mut current = initial.clone();
    let mut result = Outcome::default();
    let mut press_baseline = None;
    for (index, raw_step) in steps.iter().enumerate() {
        let fresh = match page_snapshot(
            client,
            target.page,
            target.origins,
            operation,
            &url_in_scope,
            stopped,
        ) {
            Ok(raw) => raw,
            Err(problem) => return Ok(fail(&mut result, target.observation, id, problem)),
        };
        let planned = if index == 0 {
            if fresh["observationVersion"].as_u64() != Some(initial.version) {
                return Ok(fail(
                    &mut result,
                    target.observation,
                    id,
                    error(
                        "staleObservation",
                        "The browser document changed after its observation",
                    ),
                ));
            }
            first_step.take().expect("step 0 planned before loop")
        } else {
            match BrowserObservation::from_snapshot(initial.id.clone(), &fresh).and_then(|next| {
                current = next;
                let allow_ref = current.version == initial.version;
                plan_step(
                    raw_step,
                    &current,
                    &base,
                    expected_press_text,
                    target.allow_url,
                    allow_ref,
                )
            }) {
                Ok(step) => step,
                Err(problem) => return Ok(fail(&mut result, target.observation, id, problem)),
            }
        };
        if !result.step(client, &planned, stopped) {
            *target.observation = None;
            return Ok(result.reply(id));
        }
        if planned.business {
            press_baseline = result
                .last
                .get("baselineId")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty() && value.len() <= 64)
                .map(str::to_owned);
        }
    }
    if let Some(expected) = expected {
        let fresh = match page_snapshot(
            client,
            target.page,
            target.origins,
            operation,
            &url_in_scope,
            stopped,
        ) {
            Ok(raw) => raw,
            Err(problem) => return Ok(fail(&mut result, target.observation, id, problem)),
        };
        let condition =
            BrowserObservation::from_snapshot(initial.id.clone(), &fresh).and_then(|next| {
                current = next;
                if business {
                    match (press_baseline, expected_press_text) {
                        (Some(baseline), Some(text)) => Ok(
                            json!({"kind": "exactTextLine", "text": text, "baselineId": baseline}),
                        ),
                        (None, _) => Err(error(
                            "targetChanged",
                            "No fresh browser completion baseline was available",
                        )),
                        (_, None) => Err(unsupported_action_error()),
                    }
                } else {
                    let allow_ref = current.version == initial.version;
                    condition_for(expected, &current, false, allow_ref, target.allow_url)
                }
            });
        let condition = match condition {
            Ok(value) => value,
            Err(problem) => return Ok(fail(&mut result, target.observation, id, problem)),
        };
        let mut args = base;
        args["condition"] = condition;
        args["timeoutMs"] = json!(3500);
        let previous = result.outcome.completed_steps();
        let confirmed = result.step(
            client,
            &Step {
                tool: BrowserTool::Wait,
                args,
                writes: false,
                business: false,
            },
            stopped,
        );
        result.outcome.set_completed_steps(previous);
        result.verified = confirmed;
    }
    if result.outcome.has_writes_or_uncertainty() {
        *target.observation = None;
    }
    Ok(result.reply(id))
}

fn fail(
    result: &mut Outcome,
    observation: &mut Option<BrowserObservation>,
    id: &str,
    problem: Value,
) -> Value {
    result.problem = Some(problem);
    *observation = None;
    result.reply(id)
}

#[derive(Default)]
struct Outcome {
    outcome: ActionOutcome,
    verified: bool,
    problem: Option<Value>,
    last: Value,
}

impl Outcome {
    fn step(
        &mut self,
        client: &mut impl BrowserClient,
        step: &Step,
        stopped: &dyn Fn() -> bool,
    ) -> bool {
        if stopped() {
            self.problem = Some(error("cancelled", "The browser operation was cancelled"));
            return false;
        }
        let raw = match client.call(step.tool, step.args.clone(), stopped) {
            Ok(raw) => raw,
            Err(failure) => {
                if failure.uncertain && (step.writes || step.business) {
                    self.outcome.record_step(step.business, step.writes, false);
                }
                self.problem = Some(error(
                    if stopped() {
                        "cancelled"
                    } else {
                        "engineFailed"
                    },
                    failure.message,
                ));
                return false;
            }
        };
        let dispatched = raw["dispatched"] == true;
        if let Err(problem) = check_worker_reply(&raw) {
            if dispatched {
                self.outcome.record_step(step.business, true, false);
            }
            self.problem = Some(problem);
            return false;
        }
        if matches!(step.tool, BrowserTool::Wait) && raw["satisfied"] != true {
            if dispatched {
                self.outcome.record_step(step.business, true, false);
            }
            self.problem = Some(error("timeout", "The browser condition did not hold"));
            return false;
        }
        if dispatched {
            self.outcome.record_step(step.business, true, true);
        } else {
            self.outcome.record_completed_read();
        }
        self.last = raw;
        true
    }

    fn reply(&self, id: &str) -> Value {
        let verification = if self.verified {
            Verification::Held
        } else {
            Verification::UncheckedPartial
        };
        let mut result = self.outcome.build(id, verification, self.problem.is_some());
        if let Some(problem) = &self.problem {
            result.error = Some(problem.clone());
            if result.completed_steps < 12 {
                result.stopped_at = Some(result.completed_steps);
            }
        }
        if self.outcome.has_writes_or_uncertainty() {
            result.delivery = Some(DeliveryChannel::Background);
            result.invalidated = Some("observation".into());
        }
        result.into_reply_value()
    }
}
