use ai_win_driver_kit::computer::{action_outcome::ActionResult, admission::Envelope};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

use super::super::super::{engines::SelectedWorkerProvider, sharing::desktop::interactive};
use super::{
    Channel,
    cdp_op::{LeaseMode, PreparedCommand, SelectedChrome, SelectedOp, deadline_passed},
    targets::{Reply, active, error, not_allowed},
    valid_id,
};

const MAX_OBSERVATIONS: usize = 32;
const OBSERVATION_LIFE: Duration = Duration::from_secs(30);

pub(super) struct Observed {
    id: String,
    document: String,
    at: Instant,
}

impl Observed {
    pub(super) fn preview(&self) -> (&str, &str, Instant) {
        (&self.id, &self.document, self.at + OBSERVATION_LIFE)
    }

    pub fn remember(run: &mut super::runs::Run, id: &str, document: &Value) {
        if let Some(record) = Self::new(id, document) {
            run.observations
                .retain(|seen| seen.at.elapsed() < OBSERVATION_LIFE);
            if run.observations.len() == MAX_OBSERVATIONS {
                run.observations.pop_front();
            }
            run.observations.push_back(record);
        }
    }

    pub fn new(id: &str, document: &Value) -> Option<Self> {
        let document = document
            .as_str()
            .filter(|value| value.len() == 36 && valid_id(value))?;
        Some(Self {
            id: id.to_owned(),
            document: document.to_owned(),
            at: Instant::now(),
        })
    }
}

pub(super) fn capabilities(supported: bool) -> Value {
    if supported {
        json!([{"action":"scroll","locate":[],"delivery":["background"],"routes":["script"],"verified":false}])
    } else {
        json!([])
    }
}

impl Channel {
    pub fn chrome_actions(&self) -> Vec<&'static str> {
        let available = self
            .inner
            .lock()
            .unwrap()
            .profiles
            .values()
            .any(|profile| profile.paired && profile.selected_capture);
        if available { vec!["scroll"] } else { vec![] }
    }

    pub(super) fn scroll(
        &self,
        op: &Value,
        envelope: &Envelope,
        stopped: &dyn Fn() -> bool,
        worker: Option<&dyn SelectedWorkerProvider>,
    ) -> Reply {
        let action = &op["action"];
        let direction = scroll_direction(action).ok_or_else(|| {
            error(
                "unsupported",
                "A selected Chrome tab accepts one unmeasured viewport scroll.",
            )
        })?;
        if stopped() || !interactive() {
            return Err(error(
                "cancelled",
                "The visible Chrome operation was stopped.",
            ));
        }
        let outcome = self.run_selected_cdp_op(
            SelectedOp {
                envelope,
                operation: envelope.operation_id.clone(),
                lease: LeaseMode::Exclusive("Another screen operation is running or stopping."),
            },
            &SelectedChrome { provider: worker },
            stopped,
            &|_| true,
            |run| {
                if !run
                    .target
                    .as_ref()
                    .is_some_and(|target| target["id"] == action["targetRefId"])
                {
                    return Err(not_allowed());
                }
                let observation = run
                    .observations
                    .iter()
                    .position(|seen| {
                        seen.at.elapsed() < OBSERVATION_LIFE
                            && action["observationRefId"] == seen.id
                    })
                    .and_then(|at| run.observations.remove(at))
                    .ok_or_else(|| {
                        error(
                            "staleObservation",
                            "Take a fresh screenshot of the selected Chrome tab.",
                        )
                    })?;
                run.observations.clear();
                let until = run.until.min(observation.at + OBSERVATION_LIFE);
                Ok((
                    until,
                    PreparedCommand::Scroll {
                        direction,
                        document: observation.document,
                    },
                ))
            },
        )?;

        let live = !stopped()
            && !deadline_passed(outcome.deadline)
            && interactive()
            && self.relay.endpoint().is_some()
            && active(&mut self.inner.lock().unwrap(), envelope).is_some_and(|run| {
                run.tab
                    .as_ref()
                    .is_some_and(|tab| tab.visible && tab.url == outcome.url)
            });
        let response = outcome
            .response
            .as_ref()
            .ok()
            .filter(|_| live)
            .and_then(|frame| frame["result"]["scroll"].as_str());
        let action_id = action["actionId"].as_str().unwrap_or_default();
        match response {
            Some("moved") => {
                Ok(ActionResult::chrome_scroll_settled(action_id, true).into_reply_value())
            }
            Some("boundary") => {
                Ok(ActionResult::chrome_scroll_settled(action_id, false).into_reply_value())
            }
            Some("refused") => Err(error(
                "targetChanged",
                "The selected page, focused control, or input state did not allow a scroll.",
            )),
            _ if !outcome.dispatched => {
                Err(error("cancelled", "The selected scroll did not start."))
            }
            _ => Ok(ActionResult::chrome_scroll_unconfirmed(
                action_id,
                error(
                    "cancelled",
                    "Chrome did not confirm the scroll before work stopped.",
                ),
            )
            .into_reply_value()),
        }
    }
}

fn scroll_direction(action: &Value) -> Option<&'static str> {
    if action.get("surfaceRefId").is_some()
        || action.get("postcondition").is_some()
        || action.get("recipeStepId").is_some()
    {
        return None;
    }
    let steps = action["steps"].as_array()?;
    if steps.len() != 1 {
        return None;
    }
    let step = &steps[0];
    if step["kind"] != "scroll"
        || step["amount"] != 1
        || step["measure"] == true
        || step.get("locator").is_some()
    {
        return None;
    }
    match step["direction"].as_str() {
        Some("up") => Some("up"),
        Some("down") => Some("down"),
        Some("left") => Some("left"),
        Some("right") => Some("right"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_an_unmeasured_single_viewport_step() {
        let step = json!({"kind":"scroll","direction":"down","amount":1});
        assert_eq!(scroll_direction(&json!({"steps":[step]})), Some("down"));
        assert!(scroll_direction(&json!({"steps":[step,step]})).is_none());
        assert!(
            scroll_direction(&json!({"steps":[{"kind":"scroll","direction":"down","amount":2}]}))
                .is_none()
        );
        assert!(
            scroll_direction(
                &json!({"steps":[{"kind":"scroll","direction":"down","amount":1,"measure":true}]})
            )
            .is_none()
        );
        assert!(
            scroll_direction(
                &json!({"steps":[{"kind":"scroll","direction":"diagonal","amount":1}]})
            )
            .is_none()
        );
    }
}
