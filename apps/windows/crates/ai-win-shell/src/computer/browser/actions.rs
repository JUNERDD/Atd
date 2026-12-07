use super::{
    error,
    locators::{condition_for, locate},
    observation::verified_snapshot,
    operations::{Observation, Target, checked},
    scope::checked_url,
    worker_process::{Tool, Worker},
};
use serde_json::{Value, json};

pub(super) const KINDS: [&str; 5] = ["navigate", "press", "scroll", "wait", "select"];
pub(super) const EFFECTS: [&str; 5] = ["read", "navigate", "input", "click", "submit"];

pub(super) fn capabilities() -> Vec<Value> {
    KINDS.iter().map(|action| {
        let locate: &[&str] = if matches!(*action, "navigate"|"wait") { &[] } else { &["element","semantic"] };
        let route: &[&str] = match *action {
            "navigate" | "press" => &["cdp"],
            "scroll" | "select" => &["script"],
            _ => &[],
        };
        json!({"action":action,"locate":locate,"delivery":["background"],"routes":route,"verified":false})
    }).collect()
}

struct Step {
    tool: Tool,
    args: Value,
    writes: bool,
    business: bool,
}

pub(super) fn act(
    worker: &mut Worker,
    target: &mut Target,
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
    let id = action["actionId"].as_str().ok_or_else(unsupported)?;
    let steps = action["steps"]
        .as_array()
        .filter(|values| !values.is_empty() && values.len() <= 12)
        .ok_or_else(unsupported)?;
    let observation = target
        .observation
        .as_ref()
        .filter(|record| action["observationRefId"] == record.id)
        .ok_or_else(|| {
            error(
                "staleObservation",
                "Observe the authorized browser page again",
            )
        })?;
    let base = json!({"pageId":target.page,"allowedOrigins":target.auth.scope.origins,"operationId":operation});
    let expected = action.get("postcondition");
    let business = steps.iter().any(|step| step["kind"] == "press");
    let expectation = expected
        .map(|condition| condition_for(condition, target, observation, business))
        .transpose()?;
    if business
        && expectation.as_ref().is_none_or(|condition| {
            condition["kind"] != "exactTextLine" || condition["baselineId"].is_null()
        })
    {
        return Err(error(
            "unsupported",
            "A browser button requires a fresh exact-text completion condition",
        ));
    }
    let plan = steps
        .iter()
        .map(|step| plan_step(step, target, observation, &base, expectation.as_ref()))
        .collect::<Result<Vec<_>, _>>()?;

    let mut result = Outcome::default();
    let mut press_baseline = None;
    for step in plan {
        let fresh = verified_snapshot(worker, target, operation, stopped).and_then(|raw| {
            if raw["observationVersion"] == observation.version {
                Ok(())
            } else {
                Err(error(
                    "staleObservation",
                    "The browser document changed after its observation",
                ))
            }
        });
        if let Err(problem) = fresh {
            result.problem = Some(problem);
            target.observation = None;
            return Ok(result.reply(id));
        }
        if !result.step(worker, &step, stopped) {
            target.observation = None;
            return Ok(result.reply(id));
        }
        if step.business {
            press_baseline = result
                .last
                .get("baselineId")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty() && value.len() <= 64)
                .map(str::to_owned);
        }
    }
    if let Some(mut condition) = expectation {
        if let Err(problem) = verified_snapshot(worker, target, operation, stopped) {
            result.problem = Some(problem);
            target.observation = None;
            return Ok(result.reply(id));
        }
        if business {
            if let Some(baseline) = press_baseline {
                condition["baselineId"] = json!(baseline);
            } else {
                result.problem = Some(error(
                    "targetChanged",
                    "No fresh browser completion baseline was available",
                ));
                target.observation = None;
                return Ok(result.reply(id));
            }
        }
        let mut args = base;
        args["condition"] = condition;
        args["timeoutMs"] = json!(3500);
        let previous = result.completed;
        let confirmed = result.step(
            worker,
            &Step {
                tool: Tool::Wait,
                args,
                writes: false,
                business: false,
            },
            stopped,
        );
        result.completed = previous;
        result.verified = confirmed;
    }
    if result.wrote {
        target.observation = None;
    }
    Ok(result.reply(id))
}

#[derive(Default)]
struct Outcome {
    completed: usize,
    wrote: bool,
    uncertain: bool,
    business: bool,
    verified: bool,
    problem: Option<Value>,
    last: Value,
}

impl Outcome {
    fn step(&mut self, worker: &mut Worker, step: &Step, stopped: &dyn Fn() -> bool) -> bool {
        if stopped() {
            self.problem = Some(error("cancelled", "The browser operation was cancelled"));
            return false;
        }
        let raw = match worker.call(step.tool, step.args.clone(), stopped) {
            Ok(raw) => raw,
            Err(failure) => {
                self.uncertain |= step.writes && failure.uncertain;
                self.business |= step.business && failure.uncertain;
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
        self.wrote |= raw["dispatched"] == true;
        self.business |= step.business && raw["dispatched"] == true;
        if let Err(problem) = checked(&raw) {
            self.problem = Some(problem);
            return false;
        }
        if matches!(step.tool, Tool::Wait) && raw["satisfied"] != true {
            self.problem = Some(error("timeout", "The browser condition did not hold"));
            return false;
        }
        self.last = raw;
        self.completed += 1;
        true
    }

    fn reply(&self, id: &str) -> Value {
        let dispatch = if self.uncertain {
            "dispatched"
        } else if self.wrote {
            "settled"
        } else {
            "not_dispatched"
        };
        let effect = if self.uncertain {
            "unknown"
        } else if self.verified {
            "verified"
        } else if self.wrote {
            "partial"
        } else {
            "none"
        };
        let retry = if self.business {
            "never"
        } else if self.wrote || self.uncertain {
            "after_review"
        } else {
            "safe"
        };
        let mut result = json!({"actionId":id,"dispatch":dispatch,"effect":effect,"completedSteps":self.completed,
            "evidence":[],"retry":retry});
        if let Some(problem) = &self.problem {
            result["error"] = problem.clone();
            if self.completed < 12 {
                result["stoppedAt"] = json!(self.completed);
            }
        }
        if self.wrote || self.uncertain {
            result["delivery"] = json!("background");
            result["invalidated"] = json!("observation");
        }
        json!({"kind":"actionResult","result":result})
    }
}

fn plan_step(
    step: &Value,
    target: &Target,
    observation: &Observation,
    base: &Value,
    expectation: Option<&Value>,
) -> Result<Step, Value> {
    let mut args = base.clone();
    let mut business = false;
    let tool = match step["kind"].as_str() {
        Some("navigate") => {
            let url = step["url"]
                .as_str()
                .and_then(checked_url)
                .filter(|url| target.auth.scope.matches(url))
                .ok_or_else(|| {
                    error(
                        "unsupported",
                        "Navigation is outside the authorized website scope",
                    )
                })?;
            args["url"] = json!(url.as_str());
            Tool::Navigate
        }
        Some("press") => {
            let item = locate(&step["locator"], observation)?;
            if !matches!(
                item["role"].as_str(),
                Some("button" | "checkbox" | "switch" | "tab" | "radio" | "menuitem")
            ) {
                return Err(error(
                    "unsupported",
                    "This browser action requires an ordinary button or control",
                ));
            }
            let expected = expectation
                .and_then(|item| item["text"].as_str())
                .ok_or_else(unsupported)?;
            args["expectedNewText"] = json!(expected);
            attach(&mut args, item, observation);
            args["requireEnabled"] = json!(true);
            business = true;
            Tool::Press
        }
        Some("scroll") => {
            if step["measure"] == true {
                return Err(unsupported());
            }
            let amount = step["amount"]
                .as_u64()
                .filter(|size| (1..=20).contains(size))
                .ok_or_else(unsupported)?;
            let direction = step["direction"]
                .as_str()
                .filter(|value| matches!(*value, "up" | "down" | "left" | "right"))
                .ok_or_else(unsupported)?;
            let locator = step.get("locator").ok_or_else(unsupported)?;
            attach(&mut args, locate(locator, observation)?, observation);
            args["amount"] = json!(amount);
            args["direction"] = json!(direction);
            Tool::Scroll
        }
        Some("wait") => {
            args["timeoutMs"] = json!(
                step["timeoutMs"]
                    .as_u64()
                    .filter(|ms| (1..=60_000).contains(ms))
                    .ok_or_else(unsupported)?
            );
            args["condition"] = condition_for(&step["condition"], target, observation, false)?;
            Tool::Wait
        }
        Some("select") => {
            let item = locate(&step["locator"], observation)?;
            if !matches!(item["role"].as_str(), Some("combobox" | "listbox")) {
                return Err(unsupported());
            }
            attach(&mut args, item, observation);
            args["label"] = json!(
                step["option"]
                    .as_str()
                    .filter(|value| !value.is_empty() && value.len() <= 200)
                    .ok_or_else(unsupported)?
            );
            Tool::Select
        }
        _ => return Err(unsupported()),
    };
    Ok(Step {
        tool,
        args,
        writes: !matches!(tool, Tool::Wait),
        business,
    })
}

fn attach(args: &mut Value, item: &Value, observation: &Observation) {
    args["ref"] = item["ref"].clone();
    args["observationVersion"] = json!(observation.version);
}

pub(super) fn unsupported() -> Value {
    error(
        "unsupported",
        "This action is outside the managed browser's supported operation set",
    )
}
