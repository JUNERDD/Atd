use super::{
    Owner, Session, State, actions, addon_installs,
    authorization::Authorization,
    desktop, error,
    observation::{admit_tree_request, observe},
    opening_required,
    scope::valid_id,
    worker_process::Worker,
};
use serde_json::{Value, json};

pub(super) struct Target {
    pub auth: Authorization,
    pub reference: Value,
    pub page: String,
    pub worker_generation: u64,
    pub observation: Option<Observation>,
}

pub(super) struct Observation {
    pub id: String,
    pub version: u64,
    pub elements: Vec<Value>,
    pub baseline: Option<String>,
}

pub(super) fn owns(op: &Value, kind: &str) -> bool {
    match kind {
        "prepareAccess" => {
            op["target"]["kind"] == "website" && op["target"]["browser"] == "managed"
        }
        "openAccess" => managed_binding(&op["binding"]),
        "targets" => op["bindings"]
            .as_array()
            .is_some_and(|values| values.len() == 1 && managed_binding(&values[0])),
        "act" => op["action"]["targetRefId"].as_str().is_some_and(valid_id),
        "observe" | "release" => op["targetRef"]["engine"] == "playwright",
        _ => false,
    }
}

fn managed_binding(binding: &Value) -> bool {
    binding["kind"] == "browser" && binding.get("channel").is_none()
}

impl Owner {
    pub(super) fn serve(
        &self,
        state: &mut State,
        kind: &str,
        op: &Value,
        envelope: &Value,
        host_generation: u64,
        stopped: &dyn Fn() -> bool,
    ) -> Result<Value, Value> {
        let run = envelope["runId"]
            .as_str()
            .ok_or_else(|| error("unsupported", "Missing browser run identity"))?;
        let task = envelope["taskId"]
            .as_str()
            .ok_or_else(|| error("unsupported", "Missing browser task identity"))?;
        let operation = envelope["operationId"]
            .as_str()
            .ok_or_else(|| error("unsupported", "Missing browser operation identity"))?;
        if envelope["unattended"] != false {
            return Err(error(
                "unsupported",
                "Managed browser use on Windows requires an attended run",
            ));
        }
        if stopped() {
            return Err(error("cancelled", "The browser operation was cancelled"));
        }
        let stop = || stopped() || !desktop::unlocked();
        if stop() {
            return Err(error(
                "needsPermission",
                "The Windows desktop is locked or unavailable",
            ));
        }
        match kind {
            "prepareAccess" => self.prepare(&op["target"]),
            "openAccess" => self.open(state, op, envelope, operation, &stop),
            "targets" => {
                let binding = &op["bindings"][0];
                match self.target(state, binding, envelope, operation, host_generation, &stop) {
                    Ok(reference) => {
                        Ok(json!({"kind":"targets","refs":[reference],"unavailable":[]}))
                    }
                    Err(problem) => Ok(json!({"kind":"targets","refs":[],"unavailable":[{
                        "bindingId":binding["bindingId"],"error":problem
                    }]})),
                }
            }
            "release" => {
                let reference = &op["targetRef"];
                let target =
                    checked_target(state, reference["id"].as_str(), Some(reference), task, run)?;
                let profile = target.auth.scope.profile.clone();
                state
                    .targets
                    .remove(reference["id"].as_str().unwrap_or_default());
                if !state
                    .targets
                    .values()
                    .any(|target| target.auth.scope.profile == profile)
                    && let Some(session) = state.browsers.get_mut(&profile)
                {
                    session.worker = None;
                }
                Ok(json!({"kind":"released"}))
            }
            "observe" | "act" => {
                let reference = (kind == "observe").then_some(&op["targetRef"]);
                let id =
                    reference.map_or(&op["action"]["targetRefId"], |reference| &reference["id"]);
                let key = id.as_str().ok_or_else(stale)?;
                let target = checked_target(state, Some(key), reference, task, run)?;
                target.auth.current(&self.api, state)?;
                if kind == "observe" {
                    admit_tree_request(op)?;
                }
                let profile = target.auth.scope.profile.clone();
                let session = state
                    .browsers
                    .get_mut(&profile)
                    .ok_or_else(opening_required)?;
                let target = state.targets.get_mut(key).ok_or_else(stale)?;
                let pid = session.browser.pid;
                let result = self.with_worker(session, &stop, |worker, stop| {
                    if worker.instance != target.worker_generation {
                        return Err(stale());
                    }
                    if kind == "act" {
                        if desktop::frontmost_process() == Some(pid) {
                            return Err(error(
                                "busy",
                                "Switch to Atd to leave the browser page available",
                            ));
                        }
                        let input = desktop::last_input().ok_or_else(|| {
                            error("needsPermission", "Windows cannot guard current input")
                        })?;
                        let guard = || {
                            stop()
                                || desktop::last_input() != Some(input)
                                || desktop::escape()
                                || desktop::frontmost_process() == Some(pid)
                        };
                        actions::act(worker, target, &op["action"], operation, &guard)
                    } else {
                        observe(worker, target, op, operation, stop)
                    }
                });
                if session.worker.as_mut().is_none_or(|worker| !worker.alive()) {
                    session.worker = None;
                    state
                        .targets
                        .retain(|_, entry| entry.auth.scope.profile != session.browser.id);
                }
                result
            }
            _ => Err(error("unsupported", "Unknown managed browser request")),
        }
    }

    pub(super) fn with_worker<T>(
        &self,
        session: &mut Session,
        stopped: &dyn Fn() -> bool,
        call: impl FnOnce(&mut Worker, &dyn Fn() -> bool) -> Result<T, Value>,
    ) -> Result<T, Value> {
        let browser = &session.browser;
        let stop = || {
            stopped()
                || !browser.live()
                || desktop::visible_browser_window(browser.pid, false).is_none()
        };
        if stop() {
            session.worker = None;
            return Err(opening_required());
        }
        let install = addon_installs::installed(&self.api, &self.data).map_err(|reason| {
            session.worker = None;
            error("targetUnavailable", &reason)
        })?;
        if session
            .worker
            .as_mut()
            .is_none_or(|worker| !worker.alive() || worker.stamp != install.stamp)
        {
            session.worker = None;
            let socket = browser
                .socket(&session.directory, &stop)
                .map_err(|_| opening_required())?;
            let address = socket.address;
            let stop_worker = || stop() || !browser.owns_socket(address);
            session.worker = Some(
                Worker::start(install, socket, &stop_worker)
                    .map_err(|failure| error("engineFailed", failure.message))?,
            );
        }
        let worker = session.worker.as_mut().ok_or_else(opening_required)?;
        let address = worker.socket;
        let stop_worker = || stop() || !browser.owns_socket(address);
        call(worker, &stop_worker)
    }
}

fn checked_target<'a>(
    state: &'a State,
    key: Option<&str>,
    reference: Option<&Value>,
    task: &str,
    run: &str,
) -> Result<&'a Target, Value> {
    state
        .targets
        .get(key.ok_or_else(stale)?)
        .filter(|target| {
            target.auth.task == task
                && target.auth.run == run
                && reference.is_none_or(|reference| target.reference == *reference)
        })
        .ok_or_else(stale)
}

pub(super) fn stale() -> Value {
    error(
        "targetChanged",
        "This browser reference or its authorization has changed",
    )
}

pub(super) fn checked(raw: &Value) -> Result<(), Value> {
    if raw["ok"] == true {
        return Ok(());
    }
    let code = raw["error"]["code"]
        .as_str()
        .filter(|code| {
            matches!(
                *code,
                "staleObservation"
                    | "notFound"
                    | "ambiguous"
                    | "targetChanged"
                    | "unsupported"
                    | "timeout"
                    | "cancelled"
            )
        })
        .unwrap_or("engineFailed");
    // The worker may include the page's contents in an error. Keep the error class and
    // supply local text so page data is not returned as an execution diagnostic.
    Err(error(
        code,
        "The approved browser operation could not complete",
    ))
}

#[cfg(test)]
mod tests {
    use super::super::scope::Scope;
    use super::*;

    #[test]
    fn act_uses_the_wire_target_id_and_checks_owning_task_and_run() {
        let id = "w-00112233445566778899aabbccddeeff";
        let scope = Scope::prepared(
            "Fixture",
            id.into(),
            "http://127.0.0.1:4431/ui",
            &json!(["http://127.0.0.1:4431"]),
        )
        .unwrap();
        let auth = Authorization::read(
            &json!({
                "bindingId":"binding","revision":1,"hash":"0".repeat(64)
            }),
            scope,
            &json!({"runId":"run","taskId":"task"}),
        )
        .unwrap();
        let reference = json!({"id":id,"engine":"playwright","browser":{"navigationGeneration":1}});
        let mut state = State::default();
        state.targets.insert(
            id.into(),
            Target {
                auth,
                reference: reference.clone(),
                page: "fixture-page".into(),
                worker_generation: 1,
                observation: None,
            },
        );
        assert!(owns(&json!({"action":{"targetRefId":id}}), "act"));
        assert!(!owns(&json!({"action":{"targetRef":{"id":id}}}), "act"));
        assert!(checked_target(&state, Some(id), None, "task", "run").is_ok());
        assert!(checked_target(&state, Some(id), None, "other-task", "run").is_err());
        assert!(checked_target(&state, Some(id), None, "task", "other-run").is_err());
        assert!(
            checked_target(
                &state,
                Some("w-11112233445566778899aabbccddeeff"),
                None,
                "task",
                "run"
            )
            .is_err()
        );
        assert!(checked_target(&state, Some(id), Some(&reference), "task", "run").is_ok());
        let mut altered = reference;
        altered["browser"]["navigationGeneration"] = json!(2);
        assert!(checked_target(&state, Some(id), Some(&altered), "task", "run").is_err());
    }
}
