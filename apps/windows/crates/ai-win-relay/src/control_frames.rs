use super::control_stream::{ControlEvent, ControlReply};
use ai_win_core::bridge::generated::{
    shell_modules::{ShellCallFrame, ShellCancelFrame, ShellDeclaredFrame},
    task_activity::TaskActivitySnapshotWire,
};
use serde::Deserialize;
use serde_json::{Number, Value, json, value::RawValue};
use std::{fmt, sync::Arc};

pub(crate) fn message_type(frame: &Value) -> Option<&str> {
    frame.get("type").and_then(Value::as_str)
}

pub(crate) fn computer_frame(
    raw: &str,
    frame: &Value,
    reply: &ControlReply,
) -> Result<Option<ControlEvent>, ()> {
    let event = match message_type(frame) {
        Some("computer.request") => ControlEvent::ComputerRequest {
            request: ComputerRequestFrame::decode(raw).ok_or(())?,
            reply: reply.clone(),
        },
        Some("computer.cancel") => ControlEvent::ComputerCancel {
            cancel: ComputerCancel::decode(raw).ok_or(())?,
            reply: reply.clone(),
        },
        _ => return Ok(None),
    };
    Ok(Some(event))
}

pub(crate) fn computer_binding_changed(previous: Option<&Value>, next: Option<&Value>) -> bool {
    fn binding(hello: &Value) -> Option<[&Value; 3]> {
        let host = hello.get("host")?;
        (host["lockHeld"] == true)
            .then(|| [&host["hostId"], &host["hostGeneration"], &host["protocol"]])
    }
    let before = previous.and_then(binding);
    before.is_some() && before != next.and_then(binding)
}

pub(crate) fn is_control_frame(raw: &str, frame: &Value) -> bool {
    match message_type(frame) {
        Some("status") => serde_json::from_str::<Status>(raw).is_ok_and(|frame| {
            frame.running <= i64::MAX as u64 && frame.attention <= i64::MAX as u64
        }),
        Some("task.activity") => serde_json::from_str::<Activity>(raw).is_ok(),
        Some("capability.call") => serde_json::from_str::<ShellCallFrame>(raw).is_ok(),
        Some("capability.cancel") => serde_json::from_str::<ShellCancelFrame>(raw).is_ok(),
        Some("capability.declared") => serde_json::from_str::<ShellDeclaredFrame>(raw).is_ok(),
        Some("shell.present") => {
            frame
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(identifier)
                && frame.get("request").is_some_and(Value::is_object)
        }
        Some("invalidate") => matches!(
            frame.get("scope").and_then(Value::as_str),
            Some(
                "widgets"
                    | "automations"
                    | "taskNotices"
                    | "pluginNotices"
                    | "addons"
                    | "extensions"
                    | "chromeSites"
            )
        ),
        Some("error") => frame.get("error").is_some_and(Value::is_string),
        _ => false,
    }
}

/// Settle work refused by the STA with the result shape the service awaits on this connection.
pub fn busy_response(frame: &Value) -> Option<Value> {
    match message_type(frame)? {
        "capability.call" => Some(json!({"type":"capability.reply","id":frame["call"]["id"],
            "ok":false,"error":{"code":"busy","message":"Shell is busy"}})),
        "shell.present" => {
            let result = match frame["request"]["kind"].as_str()? {
                "mcpServer" | "pluginTrust" => json!({"approved":false,"reason":"busy"}),
                "plugin" | "pluginReview" => json!({"shown":false}),
                _ => return None,
            };
            Some(json!({"type":"shell.presented","id":frame["id"],"result":result}))
        }
        _ => None,
    }
}

pub(crate) fn unreadable_call(raw: &str, frame: &Value) -> Option<Value> {
    if message_type(frame) != Some("capability.call")
        || serde_json::from_str::<ShellCallFrame>(raw).is_ok()
    {
        return None;
    }
    let id = frame
        .get("call")?
        .get("id")?
        .as_str()
        .filter(|id| identifier(id))?;
    Some(json!({
        "type":"capability.reply", "id":id, "ok":false,
        "error":{"code":"bad_request","message":"This build cannot read the capability call."}
    }))
}

fn identifier(value: &str) -> bool {
    (1..=128).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Status {
    #[serde(rename = "type")]
    _kind: String,
    running: u64,
    attention: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Activity {
    #[serde(rename = "type")]
    _kind: String,
    #[serde(rename = "snapshot")]
    _snapshot: TaskActivitySnapshotWire,
}

/// The request identity is checked separately from the operation. The provider validates the
/// full protocol-12 request from the original JSON, including its execution policy.
#[derive(Clone)]
pub struct ComputerRequestFrame {
    request: Arc<RawValue>,
    identity: RequestIdentity,
}

impl fmt::Debug for ComputerRequestFrame {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ComputerRequestFrame")
            .field("identity", &self.identity)
            .finish_non_exhaustive()
    }
}

impl ComputerRequestFrame {
    pub(crate) fn decode(raw: &str) -> Option<Self> {
        let RequestFrame { request, .. } = serde_json::from_str(raw).ok()?;
        let identity: RequestIdentity = serde_json::from_str(request.get()).ok()?;
        if ![
            &identity.request_id,
            &identity.host_id,
            &identity.service_epoch,
            &identity.envelope.run_id,
        ]
        .into_iter()
        .all(|id| identifier(id))
            || !operation_id(&identity.envelope.operation_id)
            || !valid_host_generation(&identity.host_generation)
        {
            return None;
        }
        Some(Self {
            request: Arc::from(request),
            identity,
        })
    }

    /// JSON of the inner `request`, with the original fields and number spellings intact.
    pub fn raw_request(&self) -> &str {
        self.request.get()
    }

    pub fn request_id(&self) -> &str {
        &self.identity.request_id
    }

    pub fn run_id(&self) -> &str {
        &self.identity.envelope.run_id
    }

    pub fn operation_id(&self) -> &str {
        &self.identity.envelope.operation_id
    }

    pub fn reply(&self, result: Result<Value, Value>) -> Value {
        let id = &self.identity;
        let mut reply = json!({
            "requestId": id.request_id,
            "hostId": id.host_id,
            "hostGeneration": id.host_generation,
            "serviceEpoch": id.service_epoch,
            "ok": result.is_ok(),
        });
        match result {
            Ok(value) => reply["value"] = value,
            Err(error) => reply["error"] = error,
        }
        json!({"type":"computer.reply","reply":reply})
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RequestFrame {
    #[serde(rename = "type")]
    _kind: RequestType,
    request: Box<RawValue>,
}

#[derive(Deserialize)]
enum RequestType {
    #[serde(rename = "computer.request")]
    Request,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RequestIdentity {
    request_id: String,
    host_id: String,
    host_generation: Number,
    service_epoch: String,
    envelope: OperationIdentity,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OperationIdentity {
    run_id: String,
    operation_id: String,
}

/// A protocol-12 run-wide or operation-specific cancellation (service → shell).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComputerCancel {
    pub run_id: String,
    pub operation_id: Option<String>,
    pub reason: ComputerCancelReason,
}

impl ComputerCancel {
    pub(crate) fn decode(raw: &str) -> Option<Self> {
        let CancelFrame {
            run_id,
            operation_id: operation,
            reason,
            ..
        } = serde_json::from_str(raw).ok()?;
        if !identifier(&run_id) || operation.as_deref().is_some_and(|id| !operation_id(id)) {
            return None;
        }
        Some(Self {
            run_id,
            operation_id: operation,
            reason,
        })
    }

    pub fn covers(&self, run: &str, operation: &str) -> bool {
        self.run_id == run
            && self
                .operation_id
                .as_deref()
                .is_none_or(|id| id == operation)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ComputerCancelReason {
    Stopped,
    Finished,
    TimedOut,
    Revoked,
    ShuttingDown,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CancelFrame {
    #[serde(rename = "type")]
    _kind: CancelType,
    run_id: String,
    #[serde(default, deserialize_with = "present_operation_id")]
    operation_id: Option<String>,
    reason: ComputerCancelReason,
}

#[derive(Deserialize)]
enum CancelType {
    #[serde(rename = "computer.cancel")]
    Cancel,
}

fn present_operation_id<'de, D: serde::Deserializer<'de>>(
    de: D,
) -> Result<Option<String>, D::Error> {
    String::deserialize(de).map(Some)
}

fn operation_id(value: &str) -> bool {
    !value.is_empty() && value.encode_utf16().take(129).count() <= 128
}

fn valid_host_generation(value: &Number) -> bool {
    // Include equivalent JSON float tokens for JavaScript-safe integers.
    value.as_f64().is_some_and(|number| {
        number.fract() == 0.0 && (1.0..=9_007_199_254_740_991.0).contains(&number)
    })
}

#[cfg(test)]
mod busy_tests {
    use super::*;

    #[test]
    fn busy_settles_native_approval_and_settings_requests_without_a_timeout() {
        for kind in ["mcpServer", "pluginTrust", "plugin", "pluginReview"] {
            let frame = json!({"type":"shell.present","id":"fixture","request":{"kind":kind}});
            let response = busy_response(&frame).unwrap();
            assert_eq!(response["type"], "shell.presented");
            assert_eq!(response["id"], "fixture");
            let expected = if matches!(kind, "mcpServer" | "pluginTrust") {
                json!({"approved":false,"reason":"busy"})
            } else {
                json!({"shown":false})
            };
            assert_eq!(response["result"], expected);
        }
    }
}
