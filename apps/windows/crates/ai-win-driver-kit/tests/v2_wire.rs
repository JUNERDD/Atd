use ai_win_driver_kit::*;
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::fmt::Debug;

fn check_wire<T: Debug + Serialize + DeserializeOwned>(wire: Value) {
    let model: T = serde_json::from_value(wire.clone()).unwrap();
    let mut encoded = Vec::new();
    write_frame(&mut encoded, &model).unwrap();
    let frame: Value = read_frame(encoded.as_slice()).unwrap().unwrap();
    assert_eq!(frame, wire);
}

#[test]
fn swift_request_payloads_round_trip() {
    let target = json!({"pid": 37, "windowId": 123456});
    for request in [
        json!({"type": "hello", "payload": {"clientProtocolVersion": 2}}),
        json!({"type": "probe", "payload": {"target": target}}),
        json!({"type": "prepare", "payload": {"target": target, "enableWebAccessibility": false, "occlusionKeepAlive": true}}),
        json!({"type": "release", "payload": {"target": target}}),
        json!({"type": "snapshot", "payload": {"target": target, "maxDepth": 24}}),
        json!({"type": "perform", "payload": {
            "target": target,
            "primitive": {"op": "keys", "chord": "ctrl+a"},
            "routeAllow": ["keys"],
            "deadlineMilliseconds": 900.5,
            "userTypedWithinGuard": false
        }}),
        json!({"type": "capture", "payload": {"target": target, "maxLongEdge": 600}}),
        json!({"type": "cancel", "payload": {"cancelId": 2}}),
    ] {
        check_wire::<DriverRequestFrame>(json!({"id": 3, "request": request}));
    }
}

#[test]
fn all_swift_primitive_discriminants_round_trip() {
    let element = "w1s4.e19";
    let point = json!({"x": 311.0, "y": -57.0});
    for payload in [
        json!({"op": "axAction", "element": element, "action": "showAlternateUI"}),
        json!({"op": "axSetValue", "element": element, "value": "Atd"}),
        json!({"op": "axInsertText", "element": element, "text": "檢查🥭", "replaceRange": {"location": 2, "length": 1}}),
        json!({"op": "axFocus", "element": element}),
        json!({"op": "axMenu", "path": ["File", "New"]}),
        json!({"op": "axScroll", "kind": "pageDown"}),
        json!({"op": "pointer", "point": point, "clickCount": 1}),
        json!({"op": "scroll", "point": point, "deltaX": 0.0, "deltaY": -10.0}),
        json!({"op": "keys", "chord": "shift+tab"}),
        json!({"op": "text", "text": "Atd"}),
        json!({"op": "drag", "from": point, "to": {"x": 323.0, "y": -100.0}}),
    ] {
        check_wire::<DriverPrimitive>(payload);
    }
}

#[test]
fn swift_failure_codes_remain_closed_with_dispatch_uncertainty() {
    let codes = [
        "noRoute",
        "pointerToolkit",
        "opaqueSurface",
        "textUnavailable",
        "keyUnavailable",
        "menuUnavailable",
        "secureInput",
        "dragAndDrop",
        "hover",
        "minimized",
        "offSpace",
        "fullScreen",
        "userTyping",
        "capabilityUnavailable",
        "staleElement",
        "targetGone",
        "cancelled",
        "badRequest",
        "internalError",
    ];
    for code in codes {
        for dispatched in [false, true] {
            check_wire::<DriverOutgoing>(json!({
                "kind": "response",
                "response": {
                    "id": 3,
                    "failure": {"code": code, "mayHaveDispatched": dispatched}
                }
            }));
        }
    }
    assert!(
        serde_json::from_value::<DriverFailure>(
            json!({"code": "arbitraryFailure", "mayHaveDispatched": false})
        )
        .is_err()
    );
}

#[test]
fn ready_and_receipts_match_swift_frames() {
    check_wire::<DriverOutgoing>(json!({
        "kind": "event",
        "event": {
            "type": "ready",
            "payload": {
                "protocolVersion": 2,
                "generation": 233,
                "capabilities": [{"name": "windowEvents", "available": false}]
            }
        }
    }));
    check_wire::<DriverOutgoing>(json!({
        "kind": "response",
        "response": {
            "id": 8,
            "result": {
                "type": "perform",
                "payload": {
                    "receipt": {
                        "route": "axAction", "dispatched": true,
                        "frontmost": {"frontmostPidBefore": 11, "frontmostPidAfter": 11, "targetRaised": false},
                        "elapsedMilliseconds": 31.2
                    }
                }
            }
        }
    }));
}

#[test]
fn scroll_pixels_defaults_to_false_for_both_swift_optional_forms() {
    let frame = serde_json::json!({"op": "scroll", "point": {"x": 16.0, "y": 18.0}, "deltaX": 0.0, "deltaY": -1.0});
    for payload in [frame.clone(), {
        let mut null = frame.clone();
        null["pixels"] = Value::Null;
        null
    }] {
        let request = json!({"id": 1, "request": {"type": "perform", "payload": {
            "target": {"pid": 1, "windowId": 64},
            "primitive": payload,
            "routeAllow": ["scroll"],
            "deadlineMilliseconds": 1000.0,
            "userTypedWithinGuard": false
        }}});
        let mut wire = Vec::new();
        DRIVER_FRAMING
            .write(&mut wire, &serde_json::to_vec(&request).unwrap())
            .unwrap();
        let decoded = read_frame::<DriverRequestFrame>(wire.as_slice())
            .unwrap()
            .unwrap();
        let DriverRequest::Perform(perform) = decoded.request else {
            panic!("expected perform")
        };
        assert!(matches!(
            perform.primitive,
            DriverPrimitive::Scroll { pixels: false, .. }
        ));
        assert_eq!(serde_json::to_value(perform.primitive).unwrap(), frame);
    }
}
