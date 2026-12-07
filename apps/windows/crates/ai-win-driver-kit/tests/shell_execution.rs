#[path = "../../ai-win-shell/src/computer/driver/completion.rs"]
mod completion;
#[path = "../../ai-win-shell/src/computer/coordinator/delivery.rs"]
mod delivery;
#[path = "../../ai-win-shell/src/computer/coordinator/planner.rs"]
mod planner;

#[path = "fixtures/native_action_conditions.rs"]
mod native_action_conditions;
#[path = "../../ai-win-shell/src/computer/coordinator/postcondition.rs"]
mod postcondition;

use ai_win_driver_kit::*;
use completion::Completion;
use serde_json::{Value, json};
use std::{sync::mpsc, thread, time::Duration};

fn error(code: &str, message: &str) -> Value {
    json!({"code":code,"message":message})
}

fn snapshot() -> DriverSnapshotResult {
    serde_json::from_value(json!({
        "snapshotId":"sample","target":{"pid":123,"windowId":21},"truncated":false,
        "elements":[{"index":0,"role":"AXTextField","label":"Sample","valueTruncated":false,
            "enabled":true,"focused":true,"actions":[],"settableAttributes":["AXValue"]}]
    }))
    .unwrap()
}

#[test]
fn plans_only_the_scoped_value_and_attended_foreground_routes() {
    let window = snapshot();
    let set = json!({"kind":"setValue","locator":{"ref":"sample.e0"},"text":"Ordinary sample"});
    let (primitive, route, foreground) = planner::plan(&set, &window, false).unwrap();
    assert!(matches!(primitive, DriverPrimitive::AxSetValue{element,..} if element=="sample.e0"));
    assert_eq!(route, DriverRoute::AxText);
    assert!(!foreground);

    let step = json!({"kind":"type","text":"sample"});
    assert!(planner::plan(&step, &window, false).is_err());
    assert!(matches!(
        planner::plan(&step, &window, true),
        Ok((DriverPrimitive::Text { .. }, DriverRoute::Text, true))
    ));
    for step in [
        json!({"kind":"key","key":"home","modifiers":["control"]}),
        json!({"kind":"type","text":"a".repeat(4097)}),
        json!({"kind":"setValue","locator":{"ref":"earlier.e0"},"text":"sample"}),
        json!({"kind":"click","locator":{"capture":"other","x":5,"y":5}}),
        json!({"kind":"press","locator":{"ref":"sample.e0"},"effect":"unsupported"}),
    ] {
        assert!(planner::plan(&step, &window, true).is_err(), "{step}");
    }
}

fn packet(id: i64, result: Result<DriverResult, DriverFailure>) -> DriverOutgoing {
    DriverOutgoing::Response {
        response: DriverResponseFrame::new(id, result),
    }
}

#[test]
fn cancel_ack_cannot_complete_an_unfinished_request() {
    let (wire, replies) = mpsc::channel();
    let (sent, started) = mpsc::channel();
    let (done, result) = mpsc::channel();
    let thread = thread::spawn(move || {
        done.send(completion::wait(&replies, 1, true, &|| true, || {
            sent.send(()).unwrap();
            Some(2)
        }))
        .unwrap();
    });
    started.recv().unwrap();
    wire.send(packet(2, Ok(DriverResult::Cancel(DriverAck { ok: true }))))
        .unwrap();
    assert!(matches!(
        result.recv_timeout(Duration::from_millis(30)),
        Err(mpsc::RecvTimeoutError::Timeout)
    ));
    wire.send(packet(
        1,
        Err(DriverFailure::new(DriverRefusalCode::Cancelled, "stopped")),
    ))
    .unwrap();
    assert!(
        matches!(result.recv().unwrap(),Completion::Settled(Err(f)) if f.code == DriverRefusalCode::Cancelled && !f.may_have_dispatched)
    );
    thread.join().unwrap();
}

#[test]
fn blocked_provider_requires_worker_termination_after_ack() {
    let (wire, replies) = mpsc::channel();
    wire.send(packet(2, Ok(DriverResult::Cancel(DriverAck { ok: true }))))
        .unwrap();
    let action = completion::wait(&replies, 1, true, &|| true, || Some(2));
    assert!(matches!(action,Completion::TerminateWorker(Err(f)) if f.may_have_dispatched));
}

#[test]
fn cancelled_read_discards_completed_data_and_preserves_the_worker() {
    let (wire, replies) = mpsc::channel();
    wire.send(packet(1, Ok(DriverResult::Snapshot(snapshot()))))
        .unwrap();
    wire.send(packet(2, Ok(DriverResult::Cancel(DriverAck { ok: true }))))
        .unwrap();
    let action = completion::wait(&replies, 1, false, &|| true, || Some(2));
    assert!(matches!(action, Completion::Settled(Err(f)) if !f.may_have_dispatched));
}

#[test]
fn wire_failure_and_known_delivery_preserve_effect_and_retry_policy() {
    use delivery::{Delivery, Verification};
    let mut result = Delivery::default();
    let action = json!({"actionId":"sample"});
    assert_eq!(
        result.result(&action, Verification::Absent, false)["dispatch"],
        "not_dispatched"
    );
    let (tx, rx) = mpsc::channel();
    tx.send(packet(
        1,
        Err(DriverFailure::new(DriverRefusalCode::Cancelled, "stopped").dispatched(true)),
    ))
    .unwrap();
    let Completion::Settled(Err(f)) = completion::wait(&rx, 1, true, &|| false, || None) else {
        panic!("expected original failure");
    };
    if f.may_have_dispatched {
        result.record(&json!({"kind":"setValue"}), false);
    }
    let unknown = result.result(&action, Verification::Absent, false);
    assert_eq!(unknown["effect"], "unknown");
    assert_eq!(unknown["retry"], "after_review");
    assert_eq!(unknown["completedSteps"], 0);
    let mut confirmed = Delivery::default();
    confirmed.record(&json!({"kind":"press","effect":"submit"}), true);
    assert_eq!(
        confirmed.result(&action, Verification::Absent, false)["dispatch"],
        "settled"
    );
    assert_eq!(
        confirmed.result(&action, Verification::Absent, false)["retry"],
        "never"
    );
}

#[test]
fn unrepaired_pointer_stops_service_actions_without_inventing_a_button_dispatch() {
    use delivery::{Attention, Delivery, Verification};
    for (sent, moved, code, effect, dispatch) in [
        (
            false,
            Some(true),
            DriverRefusalCode::StaleElement,
            "none",
            "not_dispatched",
        ),
        (
            true,
            Some(true),
            DriverRefusalCode::UserTyping,
            "unknown",
            "dispatched",
        ),
        (
            false,
            Some(false),
            DriverRefusalCode::UserTyping,
            "none",
            "not_dispatched",
        ),
        (
            false,
            None,
            DriverRefusalCode::Cancelled,
            "none",
            "not_dispatched",
        ),
    ] {
        let mut failure = DriverFailure::new(code, "fixture input stopped").dispatched(sent);
        failure.foreground = Some(DriverForegroundFailure {
            frontmost: DriverFrontmostCheck {
                frontmost_pid_before: Some(1),
                frontmost_pid_after: Some(1),
                target_raised: false,
            },
            pointer_moved: moved,
            user_window_restored: None,
        });
        let mut delivery = Delivery::default();
        let mut attention = Attention::default();
        let issue = attention.end_failure(&mut delivery, &json!({"kind":"click"}), &failure, true);
        let result = delivery.result(&json!({"actionId":"sample"}), Verification::Absent, true);
        assert_eq!(result["dispatch"], dispatch);
        assert_eq!(result["effect"], effect);
        assert_eq!(result["completedSteps"], 0);
        if moved == Some(true) {
            assert_eq!(issue.unwrap()["code"], "disturbed");
            assert_eq!(attention.disturbances[0]["kind"], "pointer");
            assert_eq!(attention.disturbances[0]["attribution"], "agent");
            assert_eq!(attention.disturbances[0]["repaired"], false);
        } else {
            assert!(issue.is_none());
            assert!(attention.disturbances.is_empty());
        }
    }
}
