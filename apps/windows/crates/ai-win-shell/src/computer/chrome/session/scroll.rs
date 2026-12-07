use ai_win_core::capabilities::arbiter::DeviceResource;
use serde_json::{Value, json};
use std::{
    io,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
use tokio::sync::oneshot;

use super::super::{super::browser, cdp_relay};
use super::{
    Channel,
    captures::Capture,
    recovery::{Kind, Recorded},
    store,
    targets::{Reply, active, error, not_allowed, unavailable},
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
            .any(|profile| profile.paired && profile.scroll_supported);
        if available { vec!["scroll"] } else { vec![] }
    }

    pub fn scroll(&self, op: &Value, envelope: &Value, stopped: &dyn Fn() -> bool) -> Reply {
        let action = &op["action"];
        let direction = scroll_direction(action).ok_or_else(|| {
            error(
                "unsupported",
                "A selected Chrome tab accepts one unmeasured viewport scroll.",
            )
        })?;
        if stopped() || !browser::screen_unlocked() {
            return Err(error(
                "cancelled",
                "The visible Chrome operation was stopped.",
            ));
        }
        let run_id = envelope["runId"].as_str().ok_or_else(not_allowed)?;
        let operation = envelope["operationId"].as_str().ok_or_else(not_allowed)?;
        let conn = store::random_hex()
            .map_err(|_| error("engineFailed", "Cannot identify the scroll operation."))?;
        let proof = store::random_hex()
            .map_err(|_| error("engineFailed", "Cannot seal the selected Chrome operation."))?;
        let worker = browser::selected_worker::prepare()
            .map_err(|reason| error("targetUnavailable", &reason))?;
        let (sender, receiver) = oneshot::channel();
        let (tx, selection, document, deadline, record) = {
            let mut state = self.inner.lock().unwrap();
            let run = active(&mut state, envelope)
                .filter(|run| {
                    run.target
                        .as_ref()
                        .is_some_and(|target| target["id"] == action["targetRefId"])
                })
                .ok_or_else(not_allowed)?;
            let tab = run
                .tab
                .as_ref()
                .filter(|tab| tab.visible)
                .ok_or_else(not_allowed)?;
            let target = tab.target.as_ref().ok_or_else(not_allowed)?;
            let observation = run
                .observations
                .iter()
                .position(|seen| {
                    seen.at.elapsed() < OBSERVATION_LIFE && action["observationRefId"] == seen.id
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
            let deadline = super::deadline::for_selection(envelope, until)?;
            let selection = json!({"runId":run_id,"tabId":tab.id,"targetId":target,"url":tab.url,"proof":proof,"deadline":deadline});
            let (install, connection) = (run.installation.clone(), run.connection.clone());
            let profile = state
                .profiles
                .get(&install)
                .filter(|p| p.paired && p.scroll_supported && p.id == connection)
                .ok_or_else(unavailable)?;
            let tx = profile.tx.clone();
            let process = profile.process.clone();
            let lease = self
                .devices
                .claim(&[DeviceResource::ScreenCapture])
                .map_err(|_| error("busy", "Another screen operation is running or stopping."))?;
            let record = Recorded::new(&conn, &install, operation, &proof, Kind::Scroll, profile);
            state.runs.captures.insert(
                conn.clone(),
                Capture::new(
                    run_id.to_owned(),
                    operation.to_owned(),
                    install,
                    connection,
                    process,
                    lease,
                    sender,
                )
                .scrolling(),
            );
            (tx, selection, observation.document, deadline, record)
        };
        let dispatched = AtomicBool::new(false);
        let unsupported_now =
            || stopped() || !browser::screen_unlocked() || self.relay.endpoint().is_none();
        let result = cdp_relay::exchange(
            worker,
            &conn,
            cdp_relay::Command::Scroll {
                direction,
                document: &document,
                deadline,
            },
            receiver,
            |command| {
                if unsupported_now() {
                    return Err(io::ErrorKind::Interrupted.into());
                }
                let frames = [
                    json!({"v":1,"t":"cdp.open","conn":conn,"selection":selection}),
                    json!({"v":1,"t":"cdp","conn":conn,"msg":serde_json::to_string(&command)?}),
                ];
                let mut state = self.inner.lock().unwrap();
                if active(&mut state, envelope)
                    .is_none_or(|run| !run.tab.as_ref().is_some_and(|tab| tab.visible))
                {
                    return Err(io::ErrorKind::Interrupted.into());
                }
                state.runs.captures.dispatch(&conn, &tx, frames, record)?;
                dispatched.store(true, Ordering::Release);
                Ok(())
            },
            &unsupported_now,
        );
        self.stop_capture(&conn);

        let live = !unsupported_now()
            && active(&mut self.inner.lock().unwrap(), envelope)
                .is_some_and(|run| run.tab.as_ref().is_some_and(|tab| tab.visible));
        let response = result
            .as_ref()
            .ok()
            .filter(|_| live)
            .and_then(|frame| frame["result"]["scroll"].as_str());
        match response {
            Some("moved") => Ok(action_result(action, true)),
            Some("boundary") => Ok(action_result(action, false)),
            Some("refused") => Err(error(
                "targetChanged",
                "The selected page, focused control, or input state did not allow a scroll.",
            )),
            _ if !dispatched.load(Ordering::Acquire) => {
                Err(error("cancelled", "The selected scroll did not start."))
            }
            _ => Ok(
                json!({"kind":"actionResult","result":{"actionId":action["actionId"],
                "dispatch":"dispatched","effect":"unknown","completedSteps":0,"stoppedAt":0,
                "error":error("cancelled","Chrome did not confirm the scroll before work stopped."),
                "evidence":[],"retry":"after_review","delivery":"background","route":"script","invalidated":"observation"}}),
            ),
        }
    }
}

fn action_result(action: &Value, moved: bool) -> Value {
    let summary = if moved {
        "Scrolled the selected Chrome page."
    } else {
        "The selected Chrome page is at its scroll boundary."
    };
    json!({"kind":"actionResult","result":{"actionId":action["actionId"],
        "dispatch":"settled","effect":if moved {"partial"} else {"none"},"completedSteps":1,
        "evidence":[{"kind":"text","summary":summary}],
        "retry":if moved {"after_review"} else {"safe"},
        "delivery":"background","route":"script","invalidated":"observation"}})
}

fn scroll_direction(action: &Value) -> Option<&str> {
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
    step["direction"]
        .as_str()
        .filter(|direction| matches!(*direction, "up" | "down" | "left" | "right"))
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
