use ai_win_driver_kit::{
    computer::{
        delivery::{Attention, Delivery, Verification},
        planner,
        postcondition::{self, Check, prepare},
    },
    *,
};
use serde_json::{Value, json};

fn snapshot(id: &str, label: &str) -> DriverSnapshotResult {
    serde_json::from_value(json!({
        "snapshotId": id, "target":{"pid":300,"windowId":501}, "truncated":false,
        "elements":[
            {"index":0, "role":"AXWindow", "valueTruncated":false, "actions":[],"settableAttributes":[]},
            {"index":1, "parentIndex":0, "role":"AXButton", "label":"Submit order", "enabled":true,
             "identifier":"submit", "offscreen":false, "valueTruncated":false,
             "frame":{"x":10.0,"y":30.0,"width":100.0,"height":30.0}, "actions":["AXPress"],"settableAttributes":[]},
            {"index":2, "parentIndex":0, "role":"AXStaticText", "enabled":true, "label":label, "offscreen":false, "valueTruncated":false,
             "frame":{"x":15.0,"y":65.0,"width":140.0,"height":20.0},"actions":[],"settableAttributes":[]}
        ]
    })).unwrap()
}

fn prepare_action<'a>(
    action: &'a Value,
    baseline: &DriverSnapshotResult,
) -> Result<postcondition::Outcome<'a>, &'static str> {
    let steps = action["steps"].as_array().unwrap();
    prepare(
        action,
        steps,
        baseline,
        steps.iter().any(planner::is_business),
    )
}

#[test]
fn service_submit_and_click_verify_the_same_fresh_native_result() {
    let baseline = snapshot("w1s1", "Ready for submission");
    let result = snapshot("w1s2", "Receipt\nOrder accepted");
    let condition = json!({"kind":"textAppears","text":"Order accepted"});
    for (step, route, foreground) in [
        (
            json!({"kind":"press","effect":"submit","locator":{"role":"AXButton","label":"Submit order"}}),
            DriverRoute::AxAction,
            false,
        ),
        (
            json!({"kind":"click","locator":{"ref":"w1s1.e1"}}),
            DriverRoute::Pointer,
            true,
        ),
    ] {
        let action = json!({
            "actionId":"submit-order","targetRefId":"selected","observationRefId":"before",
            "postcondition":condition,"steps":[step,{"kind":"wait","condition":condition,"timeoutMs":2500}]
        });
        let planned = prepare_action(&action, &baseline).unwrap();
        assert_eq!(planned.input_steps.len(), 1);
        assert!(planned.terminal_wait);
        assert_eq!(planned.wait.as_millis(), 2500);
        let (_, actual_route, actual_foreground) =
            planner::plan(&planned.input_steps[0], &baseline, true).unwrap();
        assert_eq!((actual_route, actual_foreground), (route, foreground));
        let postcondition = planned.condition.unwrap();
        assert_eq!(postcondition.check(&baseline), Check::Absent);
        assert_eq!(postcondition.check(&result), Check::Held);
        assert!(!postcondition.summary(true).contains("Order accepted"));
        let mut delivery = Delivery::default();
        delivery.record(&planned.input_steps[0], true);
        delivery.completed_read();
        let checked = delivery.result(&action, Verification::Held, false);
        assert_eq!(checked["dispatch"], "settled");
        assert_eq!(checked["effect"], "verified");
        assert_eq!(checked["retry"], "never");
        assert_eq!(checked["completedSteps"], 2);
    }
}

#[test]
fn refuses_missing_unsupported_and_already_satisfied_business_conditions() {
    let baseline = snapshot("w1s1", "Order accepted");
    let mut action = json!({"steps":[{"kind":"click","locator":{"ref":"w1s1.e1"}}]});
    assert!(prepare_action(&action, &baseline).is_err());
    action["postcondition"] =
        json!({"kind":"valueEquals","locator":{"ref":"w1s1.e1"},"text":"credential sentinel"});
    let error = prepare_action(&action, &baseline).err().unwrap();
    assert!(!error.contains("credential sentinel"));
    action["postcondition"] = json!({"kind":"textAppears","text":"Order accepted"});
    assert!(
        prepare_action(&action, &baseline)
            .err()
            .unwrap()
            .contains("already showed")
    );
    let mut truncated = snapshot("w1s3", "Waiting");
    truncated.truncated = true;
    assert!(prepare_action(&action, &truncated).is_err());
}

#[test]
fn will_not_verify_substrings_editable_values_hidden_or_incomplete_ui() {
    let baseline = snapshot("w1s1", "Pending");
    let action = json!({
        "steps":[{"kind":"click","locator":{"ref":"w1s1.e1"}}],
        "postcondition":{"kind":"textAppears","text":"Order accepted"}
    });
    let planned = prepare_action(&action, &baseline).unwrap();
    let postcondition = planned.condition.unwrap();
    let mut fresh = snapshot("w1s2", "Not: Order accepted");
    assert_eq!(postcondition.check(&fresh), Check::Absent);
    let element = &mut fresh.elements[2];
    element.label = Some("Order accepted".into());
    element.offscreen = Some(true);
    assert_eq!(postcondition.check(&fresh), Check::Absent);
    fresh.elements[2].offscreen = None;
    assert_eq!(postcondition.check(&fresh), Check::Unknown);
    fresh.elements[2].role = "AXTextField".into();
    fresh.elements[2].value = Some("Order accepted".into());
    fresh.elements[2].offscreen = Some(false);
    assert_eq!(postcondition.check(&fresh), Check::Absent);
    fresh.truncated = true;
    assert_eq!(postcondition.check(&fresh), Check::Unknown);
}

#[test]
fn unsettled_submit_preserves_non_replay_and_never_guesses_the_effect() {
    let step = json!({"kind":"press","effect":"submit","locator":{"ref":"w1s1.e1"}});
    let action = json!({"actionId":"submit-order","steps":[step]});
    let mut delivered = Delivery::default();
    assert_eq!(
        delivered.result(&action, Verification::Absent, true)["retry"],
        "safe"
    );
    delivered.record(&step, true);
    let unmet = delivered.result(&action, Verification::Unmet, false);
    assert_eq!(
        (
            unmet["dispatch"].as_str(),
            unmet["effect"].as_str(),
            unmet["retry"].as_str()
        ),
        (Some("settled"), Some("partial"), Some("never"))
    );
    assert_eq!(
        delivered.result(&action, Verification::Failed, true)["effect"],
        "unknown"
    );
    let mut uncertain = Delivery::default();
    uncertain.record(&step, false);
    let report = uncertain.result(&action, Verification::Absent, true);
    assert_eq!(
        (
            report["dispatch"].as_str(),
            report["effect"].as_str(),
            report["retry"].as_str()
        ),
        (Some("dispatched"), Some("unknown"), Some("never"))
    );
    assert_eq!(report["completedSteps"], 0);
}

#[test]
fn reports_activation_and_actual_restoration_even_when_no_input_reached_the_target() {
    let mut attention = Attention::default();
    let before = DriverFrontmostCheck {
        frontmost_pid_before: Some(10),
        frontmost_pid_after: Some(10),
        target_raised: true,
    };
    assert!(!attention.record(&before, Some(true), true));
    assert!(attention.used_foreground);
    assert!(
        attention.evidence[0]["summary"]
            .as_str()
            .unwrap()
            .contains("restored the original window")
    );
    let mut attention = Attention::default();
    assert!(attention.record(&before, Some(false), true));
    assert_eq!(attention.disturbances[0]["kind"], "activation");
    let format = Delivery::default().result(
        &json!({"actionId":"failed-click"}),
        Verification::Absent,
        true,
    );
    assert_eq!(format["dispatch"], "not_dispatched");
    assert_eq!(format["effect"], "none");
    assert_eq!(format["retry"], "safe");
}

#[test]
fn enabled_condition_requires_a_unique_observed_control_after_a_new_snapshot() {
    let mut baseline = snapshot("w1s1", "Ready");
    baseline.elements[1].enabled = Some(false);
    let action = json!({
        "steps":[{"kind":"press","effect":"submit","locator":{"label":"Submit order"}}],
        "postcondition":{"kind":"enabled","locator":{"ref":"w1s1.e1"}}
    });
    let planned = prepare_action(&action, &baseline).unwrap();
    let condition = planned.condition.unwrap();
    assert_eq!(condition.check(&baseline), Check::Absent);
    let mut fresh = snapshot("w1s2", "Ready");
    assert_eq!(condition.check(&fresh), Check::Held);
    fresh.elements.push(fresh.elements[1].clone());
    assert_eq!(condition.check(&fresh), Check::Unknown);
}

#[test]
fn incomplete_baselines_block_business_input_and_allow_later_read_only_verification() {
    let condition = json!({"kind":"textAppears","text":"Order accepted"});
    let business = json!({
        "actionId":"submit-order","targetRefId":"selected","observationRefId":"before",
        "postcondition":condition,"steps":[{"kind":"press","effect":"submit","locator":{"ref":"w1s1.e1"}}]
    });
    let read_only = json!({
        "actionId":"read-order-result","targetRefId":"selected","observationRefId":"before",
        "postcondition":condition,"steps":[{"kind":"wait","condition":condition,"timeoutMs":1250}]
    });
    let mut baseline = snapshot("w1s1", "Ready for submission");
    baseline.degraded_reason = Some("uiaIncomplete".into());
    assert!(
        prepare_action(&business, &baseline)
            .err()
            .unwrap()
            .contains("cannot establish")
    );

    let can_read = prepare_action(&read_only, &baseline).unwrap();
    assert!(can_read.input_steps.is_empty());
    let check = can_read.condition.unwrap();
    let mut terminal = snapshot("w1s2", "Order accepted");
    terminal.degraded_reason = Some("uiaIncomplete".into());
    assert_eq!(check.check(&terminal), Check::Unknown);
    terminal.degraded_reason = None;
    assert_eq!(check.check(&terminal), Check::Held);
    let mut result = Delivery::default();
    result.completed_read();
    let result = result.result(&read_only, Verification::Held, false);
    assert_eq!(result["dispatch"], "not_dispatched");
    assert_eq!(result["effect"], "verified");
    assert_eq!(result["retry"], "safe");
}

#[test]
fn static_geometry_failure_beats_a_match_and_empty_success_can_establish_absence() {
    let mut baseline = snapshot("w1s1", "Ready");
    let action = json!({
        "steps":[{"kind":"press","effect":"submit","locator":{"ref":"w1s1.e1"}}],
        "postcondition":{"kind":"textAppears","text":"Order accepted"}
    });
    let mut unknown = baseline.elements[2].clone();
    unknown.index = 3;
    unknown.frame = None;
    unknown.label = None;
    baseline.elements.push(unknown.clone());
    assert!(prepare_action(&action, &baseline).is_err());
    baseline.elements.pop();
    baseline.elements[2].label = None;
    let prepared = prepare_action(&action, &baseline).unwrap();
    let condition = prepared.condition.unwrap();
    assert_eq!(condition.check(&baseline), Check::Absent);

    let mut fresh = snapshot("w1s2", "Order accepted");
    unknown.frame = fresh.elements[2].frame;
    unknown.offscreen = None;
    fresh.elements.push(unknown);
    assert_eq!(condition.check(&fresh), Check::Unknown);
    fresh.elements.pop();
    assert_eq!(condition.check(&fresh), Check::Held);
}

#[test]
fn standalone_wait_observes_ordinary_text_but_ignores_editor_echo() {
    let baseline = snapshot("before", "Ready");
    let action = json!({"steps":[{"kind":"wait","condition":{"kind":"textAppears","text":"Done"},"timeoutMs":100}]});
    let planned = prepare_action(&action, &baseline).unwrap();
    assert!(planned.input_steps.is_empty());
    let condition = planned.condition.unwrap();
    let mut tree = snapshot("now", "Done");
    assert_eq!(condition.check(&tree), Check::Held);
    tree.elements[2].parent_index = Some(1);
    tree.elements[1].role = "AXTextField".into();
    assert_eq!(condition.check(&tree), Check::Absent);
    tree.elements[2].parent_index = Some(0);
    tree.elements[2].subrole = Some("AXEditableTextDescendant".into());
    assert_eq!(condition.check(&tree), Check::Absent);
    tree.elements[2].subrole = None;
    tree.elements[2].parent_index = Some(9000);
    assert_eq!(condition.check(&tree), Check::Unknown);
}
