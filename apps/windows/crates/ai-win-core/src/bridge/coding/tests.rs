use super::*;
use crate::bridge::generated::{shell_modules, task_activity, widgets};

fn call(method: &str, params: Value) -> Result<RendererMessage, BridgeError> {
    RendererMessage::decode(
        &json!({ "type": "call", "method": method, "id": 1, "params": params }).to_string(),
    )
}

#[test]
fn complete_dispatch_tables_match_the_exported_contracts() {
    assert_eq!(
        (native::CALL_COUNT, native::POST_COUNT, native::EVENT_COUNT),
        (84, 21, 39)
    );
    assert_eq!(native::DEFINITION_COUNT, 244);
    assert_eq!(
        (
            user_app::CALL_COUNT,
            user_app::POST_COUNT,
            user_app::DEFINITION_COUNT
        ),
        (4, 4, 14)
    );
    let count = |table: Tables| table.iter().map(|chunk| chunk.len()).sum::<usize>();
    assert_eq!(count(native::CALLS), native::CALL_COUNT);
    assert_eq!(count(native::RESULTS), native::CALL_COUNT);
    assert_eq!(count(native::POSTS), native::POST_COUNT);
    assert_eq!(count(native::EVENTS), native::EVENT_COUNT);
    assert_eq!(count(user_app::CALLS), user_app::CALL_COUNT);
    assert_eq!(count(user_app::RESULTS), user_app::CALL_COUNT);
    assert_eq!(count(user_app::POSTS), user_app::POST_COUNT);
}

#[test]
fn renderer_entry_rejects_bad_envelopes_and_payloads_before_dispatch() {
    assert!(matches!(
        call("app.state", json!({})),
        Ok(RendererMessage::Call { id: 1, .. })
    ));
    assert!(matches!(
        RendererMessage::decode(r#"{"type":"post","method":"bridge.ready","params":{}}"#),
        Ok(RendererMessage::Post { .. })
    ));
    assert_eq!(
        call("does.not.exist", json!({})),
        Err(BridgeError::UnknownOperation)
    );
    assert_eq!(
        call("app.state", json!({"extra": true})),
        Err(BridgeError::InvalidPayload)
    );
    assert_eq!(
        call("app.state", json!([])),
        Err(BridgeError::InvalidPayload)
    );
    assert_eq!(
        call("window.setPinned", json!([true])),
        Err(BridgeError::InvalidPayload)
    );
    for malformed in [
        r#"["call",1,"app.state",{}]"#,
        r#"{"type":"post","id":1,"method":"bridge.ready","params":{}}"#,
        r#"{"type":"post","id":null,"method":"bridge.ready","params":{}}"#,
        r#"{"type":"call","method":"app.state","params":{}}"#,
        r#"{"type":"call","id":1,"method":"app.state","params":{},"extra":true}"#,
        r#"{"type":"call","id":1,"method":"app.state","method":"app.state","params":{}}"#,
    ] {
        assert_eq!(
            RendererMessage::decode(malformed),
            Err(BridgeError::InvalidEnvelope)
        );
    }
    assert_eq!(
        RendererMessage::decode(
            r#"{"type":"call","id":1,"method":"window.setPinned","params":{"pinned":true,"pinned":false}}"#
        ),
        Err(BridgeError::InvalidPayload)
    );
    assert_eq!(
        RendererMessage::decode(r#"{"type":"call","id":0,"method":"app.state","params":{}}"#),
        Err(BridgeError::InvalidId)
    );
}

#[test]
fn null_and_absence_follow_the_field_contract() {
    assert!(call("settings.open", json!({"commandId": null, "section": null})).is_ok());
    assert_eq!(
        call("settings.open", json!({"section": null})),
        Err(BridgeError::InvalidPayload)
    );
    assert!(call("notifications.set", json!({})).is_ok());
    assert_eq!(
        call("notifications.set", json!({"attention": null})),
        Err(BridgeError::InvalidPayload)
    );
    let clear: native::SettingsOpenParams =
        serde_json::from_str(r#"{"commandId":null,"section":"system-microphone"}"#).unwrap();
    assert_eq!(
        serde_json::to_value(clear).unwrap(),
        json!({"commandId": null, "section": "system-microphone"})
    );
}

#[test]
fn selection_toolbar_accepts_control_and_keeps_its_existing_combo_limits() {
    let params = |keys| {
        json!({
            "enabled": true,
            "activation": "hold",
            "activationKeys": keys,
            "showHud": false,
            "smallIcon": "off",
            "position": "pointer",
            "excludedBundleIds": [],
            "commands": []
        })
    };
    assert!(call("toolbar.set", params(json!(["control"]))).is_ok());
    assert!(call("toolbar.set", params(json!(["option", "command", "shift"]))).is_ok());
    assert!(
        call(
            "toolbar.set",
            params(json!(["control", "option", "command", "shift"]))
        )
        .is_err()
    );
    assert!(call("toolbar.set", params(json!([]))).is_err());
}

#[test]
fn discriminant_booleans_match_their_literal_and_exact_fields() {
    assert!(
        serde_json::from_str::<native::ShortcutResult>(r#"{"id":"test","registered":true}"#)
            .is_ok()
    );
    assert!(
        serde_json::from_str::<native::ShortcutResult>(
            r#"{"id":"test","registered":false,"reason":"invalid"}"#
        )
        .is_ok()
    );
    for invalid in [
        r#"{"id":"test","registered":false}"#,
        r#"{"id":"test","registered":"true"}"#,
        r#"{"id":"test","registered":true,"reason":"invalid"}"#,
        r#"["test",true]"#,
    ] {
        assert!(serde_json::from_str::<native::ShortcutResult>(invalid).is_err());
    }
    assert!(result(1, "capture", json!({"ok": false, "reason": "noSelection"})).is_ok());
    assert!(result(1, "capture", json!({"ok": true, "reason": "noSelection"})).is_err());
    assert!(result(1, "approval.request", json!({"approved": true})).is_ok());
    assert!(result(1, "approval.request", json!({"approved": false})).is_err());
    assert!(
        result(
            1,
            "approval.request",
            json!({"approved": true, "reason": "busy"})
        )
        .is_err()
    );
}

#[test]
fn unicode_lengths_ranges_patterns_and_closed_records() {
    assert!(call("speech.speak", json!({"text": "𐌀"})).is_ok());
    assert_eq!(
        call("speech.speak", json!({"text": ""})),
        Err(BridgeError::InvalidPayload)
    );
    assert!(
        call(
            "settings.open",
            json!({"commandId": null, "section": "𐌀".repeat(32)})
        )
        .is_ok()
    );
    assert!(
        call(
            "settings.open",
            json!({"commandId": null, "section": "𐌀".repeat(33)})
        )
        .is_err()
    );
    assert!(
        serde_json::from_str::<native::CommandArguments>(
            r#"{"choices":{"a_b":"option"},"toggles":{"X":true}}"#
        )
        .is_ok()
    );
    assert!(
        serde_json::from_str::<native::CommandArguments>(
            r#"{"choices":{"a-b":"option"},"toggles":{}}"#
        )
        .is_err()
    );
    assert!(
        event(
            "socket.frames",
            json!({"frames":[{"socketId":"x","kind":"close","code":4999.0,"reason":""}]}),
        )
        .is_ok()
    );
    assert!(
        event(
            "socket.frames",
            json!({"frames":[{"socketId":"x","kind":"close","code":5000,"reason":""}]}),
        )
        .is_err()
    );
    assert!(
        event(
            "socket.frames",
            json!({"frames":[{"socketId":"x","kind":"close","code":1000.5,"reason":""}]}),
        )
        .is_err()
    );
    assert!(
        call(
            "share.text",
            json!({"text":"x","anchor":{"x":0,"y":0,"width":-0.01,"height":1}})
        )
        .is_err()
    );
}

#[test]
fn validates_user_app_params_and_reply_on_their_separate_surface() {
    assert!(matches!(
        UserAppMessage::decode(
            r#"{"type":"call","method":"link.open","params":{"url":"https://example.com/path"}}"#
        ),
        Ok(UserAppMessage::Call { .. })
    ));
    assert_eq!(
        UserAppMessage::decode(
            r#"{"type":"call","method":"link.open","params":{"url":"xhttps://example.com"}}"#
        ),
        Err(BridgeError::InvalidPayload)
    );
    assert_eq!(
        UserAppMessage::decode(r#"{"type":"post","method":"bridge.ready","params":{}}"#),
        Err(BridgeError::UnknownOperation)
    );
    assert_eq!(user_app_result("clipboard.write", &json!({})), Ok(()));
    assert_eq!(
        user_app_result("clipboard.write", &json!({"saved":true})),
        Err(BridgeError::InvalidPayload)
    );
    assert!(
        user_app_result(
            "files.pick",
            &json!({"files": vec![json!({"name":"a.txt","bytesBase64":"YQ=="}); 100]})
        )
        .is_err()
    );
}

#[test]
fn service_wire_models_validate_recursive_widgets_unique_ops_and_dates() {
    use serde_json::from_value;
    assert_eq!(shell_modules::MODULES.len(), 4);
    let valid = json!({
        "type": "capability.declare",
        "modules": [{"module": "files", "ops": ["files.pick"]}]
    });
    let mut repeats = valid.clone();
    repeats["modules"][0]["ops"] = json!(["files.pick", "files.pick"]);
    assert!(from_value::<shell_modules::ShellDeclareFrame>(valid).is_ok());
    assert!(from_value::<shell_modules::ShellDeclareFrame>(repeats).is_err());
    assert!(
        from_value::<widgets::WidgetNode>(
            json!({"type":"vstack", "children": [{"type":"spacer"}]})
        )
        .is_ok()
    );
    assert!(
        from_value::<widgets::WidgetNode>(
            json!({"type":"vstack", "children": [{"type":"spacer","unknown":true}]})
        )
        .is_err()
    );
    assert!(
        from_value::<widgets::WidgetEntry>(
            json!({"date":"2026-12-07T13:35:04.123Z","view":{"type":"spacer"}})
        )
        .is_ok()
    );
    assert!(
        from_value::<widgets::WidgetEntry>(
            json!({"date":"2026-02-31T13:35:04Z","view":{"type":"spacer"}})
        )
        .is_err()
    );
    assert!(from_value::<task_activity::ComputerActivityTargetWire>(json!([])).is_err());
}

#[test]
fn result_and_error_envelopes_are_closed_and_error_text_uses_scalar_limit() {
    assert_eq!(
        result(1, "app.state", json!({})),
        Err(BridgeError::InvalidPayload)
    );
    assert_eq!(
        result(0, "window.show", json!({})),
        Err(BridgeError::InvalidId)
    );
    assert_eq!(
        result(1, "window.show", json!({})).unwrap(),
        json!({"type":"result","id":1,"value":{}})
    );
    let message = error(1, &"𐌀".repeat(2001));
    assert_eq!(message["message"].as_str().unwrap().chars().count(), 2000);
}
