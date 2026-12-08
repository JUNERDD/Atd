use super::native::{Target, failure};
use ai_win_core::capabilities::arbiter::{DeviceArbiter, DeviceResource};
use ai_win_driver_kit::{
    computer::{
        action_outcome::{DeliveryChannel, DispatchStatus},
        admission::Envelope,
        delivery::{Attention, Delivery, Verification},
        planner::{is_business, locate, plan},
        postcondition,
        validation::{Reply, error, remaining_until},
    },
    *,
};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

pub(super) fn act(
    target: &mut Target,
    action: &Value,
    env: &Envelope,
    devices: &DeviceArbiter,
    stop: &dyn Fn() -> bool,
    progress: &super::progress::Progress<'_>,
) -> Reply {
    if action.get("surfaceRefId").is_some() || action.get("recipeStepId").is_some() {
        return Err(error(
            "unsupported",
            "Only the selected native window is available.",
        ));
    }
    let (observation, snapshot) = target
        .observation
        .take()
        .filter(|(id, _)| action["observationRefId"] == *id)
        .ok_or_else(|| error("staleObservation", "Observe the window again."))?;
    let steps = action["steps"]
        .as_array()
        .filter(|steps| !steps.is_empty() && steps.len() <= 12)
        .ok_or_else(|| error("unsupported", "Invalid action steps."))?;
    let business = steps.iter().any(is_business);
    let verification = postcondition::prepare(action, steps, &snapshot, business)
        .map_err(|message| error("unsupported", message))?;
    let deadline = remaining_until(&env.deadline_at)
        .map(|duration| (Instant::now() + duration).min(target.expires))
        .ok_or_else(|| error("timeout", "The action deadline passed."))?;
    let foreground = target.foreground && env.foreground_allowed && !env.unattended;
    let planned = verification
        .input_steps
        .iter()
        .map(|step| plan(step, &snapshot, foreground))
        .collect::<Result<Vec<_>, _>>()?;
    if planned.iter().any(|(_, route, _)| !target.supports(route)) {
        return Err(error(
            "noBackgroundRoute",
            "The selected window does not provide this route.",
        ));
    }
    let _lease = if planned.iter().any(|(_, _, foreground)| *foreground) {
        Some(
            devices
                .claim(&[DeviceResource::ForegroundInput])
                .map_err(|_| error("inputInUse", "Foreground input is busy."))?,
        )
    } else {
        None
    };
    let mut record = Delivery::default();
    let mut attention = Attention::default();
    let mut stopped_at = None;
    let mut problem = None;
    for (index, (primitive, route, foreground)) in planned.into_iter().enumerate() {
        let step = &steps[index];
        if stop() || !target.live() || Instant::now() >= deadline {
            problem = Some(error("cancelled", "The request or window grant ended."));
            stopped_at = Some(index);
            break;
        }
        let rect = locate(&snapshot, &step["locator"])
            .ok()
            .and_then(|element| element.frame);
        progress.update(
            "dispatching",
            target.window.target.window_id as usize,
            step,
            rect,
        );
        let request = DriverPerformRequest {
            target: target.window.target,
            primitive,
            route_allow: vec![route],
            deadline_milliseconds: deadline
                .saturating_duration_since(Instant::now())
                .as_millis()
                .min(5000) as f64,
            user_typed_within_guard: false,
        };
        if foreground {
            let _ = target.driver.allow_foreground();
        }
        let reply = target.driver.call(DriverRequest::Perform(request), &|| {
            stop() || Instant::now() >= deadline
        });
        let issue = match reply {
            Ok(DriverResult::Perform(response)) => {
                let receipt = response.receipt;
                if receipt.dispatched {
                    record.record(step, true);
                    attention.used_foreground |= foreground;
                } else if !is_business(step) {
                    record.completed_read();
                }
                let restored = receipt
                    .key_scope
                    .and_then(|entry| entry.user_window_restored);
                let disturbed = receipt
                    .frontmost
                    .as_ref()
                    .is_some_and(|frontmost| attention.record(frontmost, restored, foreground));
                if disturbed {
                    if !foreground {
                        target.disable(route);
                    }
                    Some(error(
                        "disturbed",
                        "The foreground changed. Review the selected window before continuing.",
                    ))
                } else if !receipt.dispatched && is_business(step) {
                    Some(error(
                        "noBackgroundRoute",
                        "The driver confirmed that it did not dispatch this step.",
                    ))
                } else {
                    None
                }
            }
            Ok(_) => {
                record.record(step, false);
                attention.used_foreground |= foreground;
                Some(error(
                    "engineFailed",
                    "The driver could not confirm delivery.",
                ))
            }
            Err(problem) => {
                let disturbance = attention.end_failure(&mut record, step, &problem, foreground);
                if !foreground && !attention.disturbances.is_empty() {
                    target.disable(route);
                }
                Some(disturbance.unwrap_or_else(|| failure(problem)))
            }
        };
        if issue.is_some() {
            problem = issue;
            stopped_at = Some(index);
            break;
        }
    }

    let mut verified = Verification::Absent;
    if problem.is_none()
        && let Some(condition) = &verification.condition
    {
        let phase = if verification.terminal_wait {
            "waiting"
        } else {
            "verifying"
        };
        progress.update(phase, 0, &Value::Null, None);
        match inspect(
            target,
            condition,
            &snapshot.snapshot_id,
            deadline,
            verification.wait,
            stop,
        ) {
            Ok(held) => {
                verified = if held {
                    Verification::Held
                } else {
                    Verification::Unmet
                };
                attention
                    .evidence
                    .insert(0, json!({"kind":"text","summary":condition.summary(held)}));
                if held && verification.terminal_wait {
                    record.completed_read();
                } else if verification.terminal_wait {
                    problem = Some(error(
                        "timeout",
                        "The selected window did not show the expected result before the wait ended.",
                    ));
                    stopped_at = Some(verification.input_steps.len());
                }
            }
            Err(error) => {
                verified = Verification::Failed;
                problem = Some(error);
                if verification.terminal_wait {
                    stopped_at = Some(verification.input_steps.len());
                }
            }
        }
    }
    progress.update(
        if problem.is_some() || verified == Verification::Unmet {
            "failed"
        } else {
            "done"
        },
        0,
        &Value::Null,
        None,
    );
    let action_id = action["actionId"].as_str().unwrap_or_default();
    let mut result = record.action_result(action_id, verified, problem.is_some());
    result.evidence = attention.evidence;
    result.disturbances = Some(attention.disturbances);
    result.invalidated = Some(observation);
    if result.dispatch != DispatchStatus::NotDispatched || attention.used_foreground {
        result.delivery = Some(if attention.used_foreground {
            DeliveryChannel::Foreground
        } else {
            DeliveryChannel::Background
        });
    }
    result.stopped_at = stopped_at;
    result.error = problem;
    Ok(result.into_reply_value())
}

fn inspect(
    target: &mut Target,
    condition: &postcondition::Condition<'_>,
    initial_snapshot: &str,
    deadline: Instant,
    wait: Duration,
    stop: &dyn Fn() -> bool,
) -> Result<bool, Value> {
    let until = (Instant::now() + wait).min(deadline);
    let selected = target.window.target;
    loop {
        if stop() || !target.live() || Instant::now() >= deadline {
            return Err(error(
                "cancelled",
                "The request or window grant ended during verification.",
            ));
        }
        let request = DriverRequest::Snapshot(DriverSnapshotRequest {
            target: selected,
            max_elements: Some(300),
            max_depth: Some(16),
        });
        let reply = target
            .driver
            .call(request, &|| stop() || Instant::now() >= deadline)
            .map_err(failure)?;
        let DriverResult::Snapshot(fresh) = reply else {
            return Err(error(
                "engineFailed",
                "The driver did not return a verification snapshot.",
            ));
        };
        if stop() || Instant::now() >= deadline {
            return Err(error("cancelled", "The request ended during verification."));
        }
        if fresh.target != selected || fresh.snapshot_id == initial_snapshot || !target.live() {
            return Err(error(
                "targetChanged",
                "The verification snapshot did not belong to the current window selection.",
            ));
        }
        let check = condition.check(&fresh);
        if check == postcondition::Check::Held {
            return Ok(true);
        }
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return if check == postcondition::Check::Absent {
                Ok(false)
            } else {
                Err(error(
                    "engineFailed",
                    "The latest snapshot could not verify the expected result.",
                ))
            };
        }
        std::thread::sleep(left.min(Duration::from_millis(80)));
    }
}
