use super::{
    BrowserCallError, BrowserClient, BrowserObservation, BrowserTool,
    actions::{ActionTarget, act},
    page_snapshot,
};
use serde_json::{Value, json};
use std::collections::VecDeque;

const SCOPE_PREFIX: &str = "https://example.test/app";

pub(super) fn allow_url(url: &str) -> Option<String> {
    (url == SCOPE_PREFIX || url.starts_with("https://example.test/app/")).then(|| url.to_owned())
}

pub(super) struct MockClient {
    pub calls: Vec<(BrowserTool, Value)>,
    replies: VecDeque<Result<Value, BrowserCallError>>,
}

impl MockClient {
    pub(super) fn new(replies: Vec<Value>) -> Self {
        Self {
            calls: Vec::new(),
            replies: replies.into_iter().map(Ok).collect(),
        }
    }
}

impl BrowserClient for MockClient {
    fn call(
        &mut self,
        tool: BrowserTool,
        args: Value,
        _stopped: &dyn Fn() -> bool,
    ) -> Result<Value, BrowserCallError> {
        self.calls.push((tool, args));
        self.replies
            .pop_front()
            .expect("scripted mock worker reply")
    }
}

pub(super) fn list_pages(url: &str) -> Value {
    json!({"ok": true, "dispatched": false, "pages": [{"pageId": "p1", "url": url, "openerId": null}]})
}

pub(super) fn observe_reply(
    url: &str,
    nav_gen: u64,
    obs_ver: u64,
    elements: Value,
    baseline: &str,
) -> Value {
    json!({
        "ok": true,
        "dispatched": false,
        "url": url,
        "navigationGeneration": nav_gen,
        "observationVersion": obs_ver,
        "elements": elements,
        "baselineId": baseline,
    })
}

pub(super) fn initial_obs(version: u64, elements: Vec<Value>) -> Option<BrowserObservation> {
    Some(BrowserObservation {
        id: "obs-1".into(),
        version,
        elements,
        baseline: Some("b-init".into()),
    })
}

#[test]
fn b9_page_snapshot_allows_navigation_generation_advance_and_checks_scope() {
    let origins = vec!["https://example.test".into()];
    let in_scope = |url: &str| allow_url(url).is_some();
    let mut client = MockClient::new(vec![
        list_pages("https://example.test/app/step2"),
        observe_reply("https://example.test/app/step2", 2, 4, json!([]), "b-2"),
        list_pages("https://example.test/app/step3"),
        observe_reply("https://example.test/app/step3", 3, 5, json!([]), "b-3"),
        list_pages("https://evil.test/phish"),
        list_pages("https://example.test/app/step3"),
        observe_reply("https://example.test/app/step3", 0, 5, json!([]), "b-3"),
    ]);

    let second = page_snapshot(&mut client, "p1", &origins, "op-1", &in_scope, &|| false).unwrap();
    assert_eq!(second["navigationGeneration"], 2);
    let third = page_snapshot(&mut client, "p1", &origins, "op-2", &in_scope, &|| false).unwrap();
    assert_eq!(third["navigationGeneration"], 3);

    let out_of_scope =
        page_snapshot(&mut client, "p1", &origins, "op-3", &in_scope, &|| false).unwrap_err();
    assert_eq!(out_of_scope["code"], "targetChanged");

    let zero_gen =
        page_snapshot(&mut client, "p1", &origins, "op-4", &in_scope, &|| false).unwrap_err();
    assert_eq!(zero_gen["code"], "targetChanged");
}

#[test]
fn b9_navigate_and_navigating_press_postconditions_succeed() {
    let origins = vec!["https://example.test".into()];
    let mut obs = initial_obs(1, vec![]);
    let mut nav_client = MockClient::new(vec![
        list_pages("https://example.test/app/start"),
        observe_reply("https://example.test/app/start", 1, 1, json!([]), "b-init"),
        json!({"ok": true, "dispatched": true, "navigationGeneration": 2, "observationVersion": 2}),
        list_pages("https://example.test/app/next"),
        observe_reply("https://example.test/app/next", 2, 2, json!([]), "b-next"),
        json!({"ok": true, "dispatched": false, "satisfied": true}),
    ]);
    let nav_reply = act(
        &mut nav_client,
        ActionTarget {
            page: "p1",
            origins: &origins,
            observation: &mut obs,
            allow_url: &allow_url,
        },
        &json!({
            "actionId": "act-nav",
            "observationRefId": "obs-1",
            "steps": [{"kind": "navigate", "url": "https://example.test/app/next"}],
            "postcondition": {"kind": "urlMatches", "pattern": "https://example.test/app/next"}
        }),
        "op-nav",
        &|| false,
    )
    .unwrap();
    assert_eq!(nav_reply["result"]["dispatch"], "settled");
    assert_eq!(nav_reply["result"]["effect"], "verified");
    assert_eq!(nav_reply["result"]["completedSteps"], 1);
    assert_eq!(nav_client.calls.last().unwrap().0, BrowserTool::Wait);

    let submit = json!({"ref": "1.1", "role": "button", "name": "Submit", "enabled": true});
    let mut press_obs = initial_obs(1, vec![submit.clone()]);
    let mut press_client = MockClient::new(vec![
        list_pages("https://example.test/app/form"),
        observe_reply(
            "https://example.test/app/form",
            1,
            1,
            json!([submit]),
            "b-init",
        ),
        json!({"ok": true, "dispatched": true, "baselineId": "b-press", "navigationGeneration": 2, "observationVersion": 2}),
        list_pages("https://example.test/app/receipt"),
        observe_reply(
            "https://example.test/app/receipt",
            2,
            2,
            json!([]),
            "b-after",
        ),
        json!({"ok": true, "dispatched": false, "satisfied": true}),
    ]);
    let press_reply = act(
        &mut press_client,
        ActionTarget {
            page: "p1",
            origins: &origins,
            observation: &mut press_obs,
            allow_url: &allow_url,
        },
        &json!({
            "actionId": "act-press",
            "observationRefId": "obs-1",
            "steps": [{"kind": "press", "locator": {"role": "button", "name": "Submit"}}],
            "postcondition": {"kind": "textAppears", "text": "Order accepted"}
        }),
        "op-press",
        &|| false,
    )
    .unwrap();
    assert_eq!(press_reply["result"]["dispatch"], "settled");
    assert_eq!(press_reply["result"]["effect"], "verified");
    assert_eq!(press_reply["result"]["retry"], "never");
    assert_eq!(
        press_client.calls.last().unwrap().1["condition"]["baselineId"],
        "b-press"
    );
}

#[test]
fn b9_multi_step_navigate_wait_and_select_press_advance_observation() {
    let origins = vec!["https://example.test".into()];
    let mut nav_obs = initial_obs(1, vec![]);
    let mut nav_wait = MockClient::new(vec![
        list_pages("https://example.test/app/a"),
        observe_reply("https://example.test/app/a", 1, 1, json!([]), "b-init"),
        json!({"ok": true, "dispatched": true, "navigationGeneration": 2, "observationVersion": 2}),
        list_pages("https://example.test/app/b"),
        observe_reply("https://example.test/app/b", 2, 2, json!([]), "b-2"),
        json!({"ok": true, "dispatched": false, "satisfied": true}),
    ]);
    let nav_wait_reply = act(
        &mut nav_wait,
        ActionTarget {
            page: "p1",
            origins: &origins,
            observation: &mut nav_obs,
            allow_url: &allow_url,
        },
        &json!({
            "actionId": "act-nw",
            "observationRefId": "obs-1",
            "steps": [
                {"kind": "navigate", "url": "https://example.test/app/b"},
                {"kind": "wait", "timeoutMs": 1000, "condition": {"kind": "urlMatches", "pattern": "https://example.test/app/b"}}
            ]
        }),
        "op-nw",
        &|| false,
    )
    .unwrap();
    assert_eq!(nav_wait_reply["result"]["completedSteps"], 2);
    assert_eq!(nav_wait_reply["result"]["dispatch"], "settled");
    assert!(nav_wait_reply["result"]["error"].is_null());

    let combo = json!({"ref": "1.1", "role": "combobox", "name": "Plan", "enabled": true});
    let disabled_submit =
        json!({"ref": "1.2", "role": "button", "name": "Submit", "enabled": false});
    let enabled_submit = json!({"ref": "1.3", "role": "button", "name": "Submit", "enabled": true});
    let mut sp_obs = initial_obs(1, vec![combo.clone(), disabled_submit.clone()]);
    let mut sp_client = MockClient::new(vec![
        list_pages("https://example.test/app/form"),
        observe_reply(
            "https://example.test/app/form",
            1,
            1,
            json!([combo.clone(), disabled_submit]),
            "b-init",
        ),
        json!({"ok": true, "dispatched": true, "observationVersion": 2, "verified": true}),
        list_pages("https://example.test/app/form"),
        observe_reply(
            "https://example.test/app/form",
            1,
            2,
            json!([combo, enabled_submit]),
            "b-2",
        ),
        json!({"ok": true, "dispatched": true, "baselineId": "b-p2", "observationVersion": 3}),
        list_pages("https://example.test/app/done"),
        observe_reply("https://example.test/app/done", 2, 4, json!([]), "b-4"),
        json!({"ok": true, "dispatched": false, "satisfied": true}),
    ]);
    let sp_reply = act(
        &mut sp_client,
        ActionTarget {
            page: "p1",
            origins: &origins,
            observation: &mut sp_obs,
            allow_url: &allow_url,
        },
        &json!({
            "actionId": "act-sp",
            "observationRefId": "obs-1",
            "steps": [
                {"kind": "select", "locator": {"role": "combobox", "name": "Plan"}, "option": "Pro"},
                {"kind": "press", "locator": {"role": "button", "name": "Submit"}}
            ],
            "postcondition": {"kind": "textAppears", "text": "Saved"}
        }),
        "op-sp",
        &|| false,
    )
    .unwrap();
    assert_eq!(sp_reply["result"]["dispatch"], "settled");
    assert_eq!(sp_reply["result"]["effect"], "verified");
    assert_eq!(sp_reply["result"]["completedSteps"], 2);
    let press_call = sp_client
        .calls
        .iter()
        .find(|(tool, _)| *tool == BrowserTool::Press)
        .unwrap();
    assert_eq!(press_call.1["ref"], "1.3");
    assert_eq!(press_call.1["observationVersion"], 2);
}
