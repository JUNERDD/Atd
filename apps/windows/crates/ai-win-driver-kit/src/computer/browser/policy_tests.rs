use super::{
    BrowserObservation, BrowserTool,
    actions::{ActionTarget, act},
    admit_operation,
    locators::{condition_for, locate},
    tests::{MockClient, allow_url, initial_obs, list_pages, observe_reply},
};
use serde_json::json;

#[test]
fn b9_rejects_stale_step0_and_stale_ref_after_dom_mutation() {
    let origins = vec!["https://example.test".into()];
    let mut stale_obs = initial_obs(1, vec![]);
    let mut stale_client = MockClient::new(vec![
        list_pages("https://example.test/app/a"),
        observe_reply("https://example.test/app/a", 1, 2, json!([]), "b-2"),
    ]);
    let stale_reply = act(
        &mut stale_client,
        ActionTarget {
            page: "p1",
            origins: &origins,
            observation: &mut stale_obs,
            allow_url: &allow_url,
        },
        &json!({
            "actionId": "act-stale",
            "observationRefId": "obs-1",
            "steps": [{"kind": "navigate", "url": "https://example.test/app/b"}]
        }),
        "op-stale",
        &|| false,
    )
    .unwrap();
    assert_eq!(stale_reply["result"]["dispatch"], "not_dispatched");
    assert_eq!(stale_reply["result"]["error"]["code"], "staleObservation");

    // Step 1 using a positional ref after step 0 mutated observationVersion is rejected safely
    // while preserving step 0's completed write.
    let combo = json!({"ref": "1.1", "role": "combobox", "name": "Plan", "enabled": true});
    let submit = json!({"ref": "1.2", "role": "button", "name": "Submit", "enabled": true});
    let shifted = json!({"ref": "1.2", "role": "button", "name": "Delete", "enabled": true});
    let mut obs = initial_obs(1, vec![combo.clone(), submit.clone()]);
    let mut client = MockClient::new(vec![
        list_pages("https://example.test/app/form"),
        observe_reply(
            "https://example.test/app/form",
            1,
            1,
            json!([combo.clone(), submit]),
            "b-init",
        ),
        json!({"ok": true, "dispatched": true, "observationVersion": 2, "verified": true}),
        list_pages("https://example.test/app/form"),
        observe_reply(
            "https://example.test/app/form",
            1,
            2,
            json!([combo, shifted]),
            "b-2",
        ),
    ]);
    let reply = act(
        &mut client,
        ActionTarget {
            page: "p1",
            origins: &origins,
            observation: &mut obs,
            allow_url: &allow_url,
        },
        &json!({
            "actionId": "act-ref-drift",
            "observationRefId": "obs-1",
            "steps": [
                {"kind": "select", "locator": {"ref": "1.1"}, "option": "Pro"},
                {"kind": "press", "locator": {"ref": "1.2"}}
            ],
            "postcondition": {"kind": "textAppears", "text": "Saved"}
        }),
        "op-ref-drift",
        &|| false,
    )
    .unwrap();
    assert_eq!(reply["result"]["dispatch"], "settled");
    assert_eq!(reply["result"]["effect"], "partial");
    assert_eq!(reply["result"]["completedSteps"], 1);
    assert_eq!(reply["result"]["stoppedAt"], 1);
    assert_eq!(reply["result"]["error"]["code"], "staleObservation");
    assert!(
        client
            .calls
            .iter()
            .all(|(tool, _)| *tool != BrowserTool::Press)
    );
}

#[test]
fn b10_dispatched_worker_error_emits_dispatched_and_unknown_effect() {
    let origins = vec!["https://example.test".into()];
    let submit = json!({"ref": "1.1", "role": "button", "name": "Submit", "enabled": true});
    let mut obs = initial_obs(1, vec![submit.clone()]);
    let mut client = MockClient::new(vec![
        list_pages("https://example.test/app/form"),
        observe_reply(
            "https://example.test/app/form",
            1,
            1,
            json!([submit]),
            "b-init",
        ),
        json!({
            "ok": false,
            "dispatched": true,
            "error": {"code": "timeout", "message": "click timed out after dispatch"}
        }),
    ]);
    let reply = act(
        &mut client,
        ActionTarget {
            page: "p1",
            origins: &origins,
            observation: &mut obs,
            allow_url: &allow_url,
        },
        &json!({
            "actionId": "act-b10",
            "observationRefId": "obs-1",
            "steps": [{"kind": "press", "locator": {"role": "button", "name": "Submit"}}],
            "postcondition": {"kind": "textAppears", "text": "Done"}
        }),
        "op-b10",
        &|| false,
    )
    .unwrap();
    assert_eq!(reply["result"]["dispatch"], "dispatched");
    assert_eq!(reply["result"]["effect"], "unknown");
    assert_eq!(reply["result"]["retry"], "never");
    assert_eq!(reply["result"]["completedSteps"], 0);
    assert_eq!(reply["result"]["stoppedAt"], 0);
    assert_eq!(reply["result"]["delivery"], "background");
    assert_eq!(reply["result"]["invalidated"], "observation");
    assert_eq!(reply["result"]["error"]["code"], "timeout");
    assert!(obs.is_none());

    // Pre-dispatch refusal on step 0 remains not_dispatched + none + safe.
    let mut pre_obs = initial_obs(1, vec![]);
    let mut pre_client = MockClient::new(vec![
        list_pages("https://example.test/app/a"),
        observe_reply("https://example.test/app/a", 1, 1, json!([]), "b-init"),
        json!({
            "ok": false,
            "dispatched": false,
            "error": {"code": "unsupported", "message": "refused before dispatch"}
        }),
    ]);
    let pre_reply = act(
        &mut pre_client,
        ActionTarget {
            page: "p1",
            origins: &origins,
            observation: &mut pre_obs,
            allow_url: &allow_url,
        },
        &json!({
            "actionId": "act-b10-pre",
            "observationRefId": "obs-1",
            "steps": [{"kind": "navigate", "url": "https://example.test/app/b"}]
        }),
        "op-b10-pre",
        &|| false,
    )
    .unwrap();
    assert_eq!(pre_reply["result"]["dispatch"], "not_dispatched");
    assert_eq!(pre_reply["result"]["effect"], "none");
    assert_eq!(pre_reply["result"]["retry"], "safe");
    assert_eq!(pre_reply["result"]["completedSteps"], 0);
}

#[test]
fn b37_enabled_condition_resolves_disabled_controls_while_actions_require_enabled() {
    let obs = BrowserObservation {
        id: "obs-1".into(),
        version: 1,
        elements: vec![
            json!({"ref": "1.1", "role": "button", "name": "Submit", "enabled": false}),
            json!({"ref": "1.2", "role": "button", "name": "Dup", "enabled": false}),
            json!({"ref": "1.3", "role": "button", "name": "Dup", "enabled": true}),
        ],
        baseline: Some("b-1".into()),
    };
    let semantic = condition_for(
        &json!({"kind": "enabled", "locator": {"role": "button", "name": "Submit"}}),
        &obs,
        false,
        true,
        &allow_url,
    )
    .unwrap();
    assert_eq!(semantic, json!({"kind": "enabled", "ref": "1.1"}));

    let by_ref = condition_for(
        &json!({"kind": "enabled", "locator": {"ref": "1.1"}}),
        &obs,
        false,
        true,
        &allow_url,
    )
    .unwrap();
    assert_eq!(by_ref, json!({"kind": "enabled", "ref": "1.1"}));

    let ambiguous = condition_for(
        &json!({"kind": "enabled", "locator": {"role": "button", "name": "Dup"}}),
        &obs,
        false,
        true,
        &allow_url,
    )
    .unwrap_err();
    assert_eq!(ambiguous["code"], "ambiguous");

    // Interactive action locators still filter out disabled controls.
    let disabled_press = locate(
        &json!({"role": "button", "name": "Submit"}),
        &obs,
        true,
        true,
    );
    assert_eq!(disabled_press.unwrap_err()["code"], "notFound");
    let enabled_dup = locate(&json!({"role": "button", "name": "Dup"}), &obs, true, true).unwrap();
    assert_eq!(enabled_dup["ref"], "1.3");

    // End-to-end `wait` on a currently disabled control dispatches `Tool::Wait` with its ref.
    let origins = vec!["https://example.test".into()];
    let mut act_obs = Some(obs);
    let mut client = MockClient::new(vec![
        list_pages("https://example.test/app/form"),
        observe_reply("https://example.test/app/form", 1, 1, json!([]), "b-1"),
        json!({"ok": true, "dispatched": false, "satisfied": true}),
    ]);
    let reply = act(
        &mut client,
        ActionTarget {
            page: "p1",
            origins: &origins,
            observation: &mut act_obs,
            allow_url: &allow_url,
        },
        &json!({
            "actionId": "act-b37",
            "observationRefId": "obs-1",
            "steps": [{
                "kind": "wait",
                "timeoutMs": 1000,
                "condition": {"kind": "enabled", "locator": {"role": "button", "name": "Submit"}}
            }]
        }),
        "op-b37",
        &|| false,
    )
    .unwrap();
    assert_eq!(reply["result"]["completedSteps"], 1);
    assert!(reply["result"]["error"].is_null());
    assert_eq!(
        client.calls.last().unwrap().1["condition"],
        json!({"kind": "enabled", "ref": "1.1"})
    );
}

#[test]
fn b38_locked_desktop_exempts_release_only() {
    assert!(admit_operation("release", false, false).is_ok());
    assert_eq!(
        admit_operation("release", true, false).unwrap_err()["code"],
        "cancelled"
    );
    for kind in ["prepareAccess", "openAccess", "targets", "observe", "act"] {
        assert_eq!(
            admit_operation(kind, false, false).unwrap_err()["code"],
            "needsPermission",
            "{kind} must reject locked desktop"
        );
        assert!(admit_operation(kind, false, true).is_ok());
    }
}
