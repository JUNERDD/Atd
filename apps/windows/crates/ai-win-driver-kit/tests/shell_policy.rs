use ai_win_driver_kit::computer::admission;
use serde_json::{Value, json};

fn frame(op: Value) -> Value {
    json!({
        "requestId": "request-1",
        "hostId": "test-host",
        "hostGeneration": 3,
        "serviceEpoch": "epoch-1",
        "envelope": {
            "taskId": "task-1",
            "runId": "run-1",
            "executionId": "root:run-1",
            "toolCallId": "call-1",
            "operationId": "op-1",
            "unattended": false,
            "foregroundAllowed": false,
            "deadlineAt": "2030-01-01T00:00:00.000Z"
        },
        "op": op
    })
}

fn admitted(v: &Value) -> bool {
    admission::admit(&v.to_string(), "test-host", 3).is_ok_and(|r| {
        r.env.to_value() == v["envelope"]
            && r.env.task_id == "task-1"
            && r.env.run_id == "run-1"
            && r.op == v["op"]
            && r.epoch == v["serviceEpoch"]
            && r.deadline == v["envelope"]["deadlineAt"]
    })
}

#[test]
fn attended_native_foreground_requires_the_actual_root_execution() {
    let mut v = frame(json!({
        "kind": "act",
        "action": {
            "actionId": "abc32d27-032f-4cdc-b873-890c6eeca99b",
            "targetRefId": "observed-native",
            "observationRefId": "snapshot-1",
            "steps": [{"kind": "key", "key": "home", "locator": {"ref": "edit-1"}}]
        }
    }));
    v["envelope"]["foregroundAllowed"] = json!(true);
    let parsed = admission::admit(&v.to_string(), "test-host", 3).unwrap();
    assert!(parsed.env.foreground_allowed && parsed.env.is_root_execution());
    v["envelope"]["executionId"] = json!("worker:run-1");
    assert!(!admitted(&v));
    v["envelope"]["executionId"] = json!("root:run-1");
    v["envelope"]["unattended"] = json!(true);
    assert!(!admitted(&v));
}

#[test]
fn visual_source_start_accepts_only_the_system_picker() {
    let mut v = frame(json!({"kind": "screenShare", "mode": "start"}));
    assert!(admitted(&v));
    v["op"]["path"] = json!("fixture.jpg");
    assert!(!admitted(&v));
    v["op"].as_object_mut().unwrap().remove("path");
    v["envelope"]["grantRef"] = json!({});
    assert!(!admitted(&v));
}

#[test]
fn attended_managed_and_selected_chrome_requests_do_not_carry_foreground_access() {
    for channel in [None, Some("chrome")] {
        let mut binding = json!({
            "kind": "browser",
            "bindingId": "site-1",
            "revision": 1,
            "hash": "a".repeat(64),
            "label": "Owned sample",
            "profileId": "fixture",
            "allowedOrigins": ["https://fixture.invalid"],
            "startUrl": "https://fixture.invalid/app",
            "pageRule": {"urlPrefix": "https://fixture.invalid/app"}
        });
        if let Some(channel) = channel {
            binding["channel"] = json!(channel);
        }
        let mut v = frame(json!({"kind": "openAccess", "binding": binding, "persistent": true}));
        assert!(admitted(&v));
        v["envelope"]["foregroundAllowed"] = json!(true);
        assert!(!admitted(&v));
    }
}

#[test]
fn stale_host_unknown_operation_and_unbound_visual_context_are_rejected() {
    let mut v = frame(
        json!({"kind": "screenContext", "includeShared": true, "targetRefIds": [], "limit": 1}),
    );
    assert!(admitted(&v));
    v["envelope"]["executionId"] = json!("root:other-run");
    assert!(!admitted(&v));
    v["envelope"]["executionId"] = json!("root:run-1");
    v["hostGeneration"] = json!(2);
    assert!(!admitted(&v));
    v["hostGeneration"] = json!(3);
    v["op"] = json!({"kind": "unknown"});
    assert!(!admitted(&v));
}
