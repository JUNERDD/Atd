use super::{operations::Target, scope::checked_url, worker_process::Worker};
use ai_win_driver_kit::computer::browser::actions::{ActionTarget, act as run_action};
use serde_json::Value;

pub(super) use ai_win_driver_kit::computer::browser::actions::{EFFECTS, KINDS, capabilities};

pub(super) fn act(
    worker: &mut Worker,
    target: &mut Target,
    action: &Value,
    operation: &str,
    stopped: &dyn Fn() -> bool,
) -> Result<Value, Value> {
    let scope = &target.auth.scope;
    let allow_url = |value: &str| {
        checked_url(value)
            .filter(|url| scope.matches(url))
            .map(String::from)
    };
    run_action(
        worker,
        ActionTarget {
            page: &target.page,
            origins: &scope.origins,
            observation: &mut target.observation,
            allow_url: &allow_url,
        },
        action,
        operation,
        stopped,
    )
}
