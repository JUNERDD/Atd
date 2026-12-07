use serde::Deserialize;
use serde_json::{Value, json};

pub(crate) struct Admitted {
    pub env: Value,
    pub op: Value,
    pub epoch: String,
    pub deadline: String,
}

fn error(code: &str, message: &str) -> Value {
    json!({"code":code,"message":message})
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Frame {
    request_id: String,
    host_id: String,
    host_generation: u64,
    service_epoch: String,
    envelope: Envelope,
    op: Value,
}
#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Envelope {
    task_id: String,
    run_id: String,
    execution_id: String,
    tool_call_id: String,
    operation_id: String,
    unattended: bool,
    foreground_allowed: bool,
    deadline_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    grant_ref: Option<Value>,
}
fn identifier(s: &str) -> bool {
    (1..=128).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
}
pub(crate) fn admit(raw: &str, host: &str, generation: u64) -> Result<Admitted, Value> {
    let f: Frame =
        serde_json::from_str(raw).map_err(|_| error("unsupported", "Invalid computer request."))?;
    if f.host_id != host || f.host_generation != generation {
        return Err(error("hostUnavailable", "Stale computer host generation."));
    }
    let e = f.envelope;
    if ![&f.request_id, &f.service_epoch, &e.task_id, &e.run_id]
        .into_iter()
        .all(|s| identifier(s))
        || e.operation_id.is_empty()
        || e.operation_id.len() > 128
        || e.execution_id.len() > 256
        || e.tool_call_id.len() > 256
    {
        return Err(error("unsupported", "Invalid request identity."));
    }
    let kind = f.op["kind"].as_str().unwrap_or("");
    if !matches!(kind, "release" | "status") && (e.unattended || e.grant_ref.is_some()) {
        return Err(error(
            "notQualified",
            "This host requires an attended session.",
        ));
    }
    if matches!(kind, "screenContext" | "screenShare")
        && e.execution_id != format!("root:{}", e.run_id)
    {
        return Err(error(
            "needsConsent",
            "Visual monitoring requires the attended root task.",
        ));
    }
    if e.foreground_allowed
        && (!matches!(kind, "targets" | "act")
            || e.unattended
            || e.execution_id != format!("root:{}", e.run_id))
    {
        return Err(error(
            "needsConsent",
            "Foreground input requires an attended root operation.",
        ));
    }
    if !valid_arguments(kind, &f.op) {
        return Err(error(
            "unsupported",
            "Invalid parameters for this computer operation.",
        ));
    }
    let allowed: &[&str] = match kind {
        "screenShare" => match f.op["mode"].as_str() {
            Some("start") => &["kind", "mode"],
            Some("read") => &["kind", "mode", "after", "timeoutMs"],
            Some("stop") => &["kind", "mode", "sourceId"],
            _ => &[],
        },
        "screenContext" => &["kind", "targetRefIds", "includeShared", "limit"],
        "prepareAccess" => &["kind", "target"],
        "openAccess" => &["kind", "binding", "persistent", "requestedUrl"],
        "targets" => &["kind", "bindings"],
        "observe" => &["kind", "targetRef", "surfaceRefId", "include", "region"],
        "act" => &["kind", "action"],
        "release" => &["kind", "targetRef"],
        "status" => &["kind", "actionIds"],
        _ => &[],
    };
    if allowed.is_empty()
        || f.op
            .as_object()
            .is_none_or(|m| m.keys().any(|k| !allowed.contains(&k.as_str())))
    {
        return Err(error("unsupported", "Unknown operation or parameters."));
    }
    Ok(Admitted {
        deadline: e.deadline_at.clone(),
        env: serde_json::to_value(e).expect("serializable execution envelope"),
        op: f.op,
        epoch: f.service_epoch,
    })
}

fn strings(v: &Value, limit: usize) -> bool {
    v.as_array().is_some_and(|a| {
        a.len() <= limit
            && a.iter()
                .all(|v| v.as_str().is_some_and(|s| !s.is_empty() && s.len() <= 256))
    })
}
fn valid_arguments(kind: &str, op: &Value) -> bool {
    match kind {
        "act" => {
            let a = &op["action"];
            a.as_object().is_some_and(|o| {
                o.keys().all(|k| {
                    matches!(
                        k.as_str(),
                        "actionId"
                            | "observationRefId"
                            | "targetRefId"
                            | "surfaceRefId"
                            | "postcondition"
                            | "recipeStepId"
                            | "steps"
                    )
                })
            }) && ["actionId", "targetRefId", "observationRefId"]
                .iter()
                .all(|k| {
                    a[*k]
                        .as_str()
                        .is_some_and(|s| !s.is_empty() && s.len() <= 256)
                })
                && a["steps"]
                    .as_array()
                    .is_some_and(|s| (1..=12).contains(&s.len()))
        }
        "screenShare" => match op["mode"].as_str() {
            Some("start") => true,
            Some("stop") => op
                .get("sourceId")
                .is_none_or(|s| s.as_str().is_some_and(identifier)),
            Some("read") => {
                op["timeoutMs"].as_u64().is_some_and(|t| t <= 30000)
                    && op.get("after").is_none_or(|v| {
                        v.as_array().is_some_and(|a| {
                            a.len() <= 4
                                && a.iter().all(|c| {
                                    c.as_object().is_some_and(|o| o.len() == 2)
                                        && c["sourceId"].as_str().is_some_and(identifier)
                                        && c["sequence"].as_u64().is_some()
                                })
                        })
                    })
            }
            _ => false,
        },
        "screenContext" => {
            op["includeShared"].is_boolean()
                && strings(&op["targetRefIds"], 4)
                && op["limit"].as_u64().is_some_and(|n| (1..=4).contains(&n))
        }
        "openAccess" => {
            op["persistent"].is_boolean()
                && op["binding"]["bindingId"].as_str().is_some_and(identifier)
                && op["binding"]["revision"].as_u64().is_some_and(|n| n > 0)
        }
        "status" => strings(&op["actionIds"], 100),
        _ => true,
    }
}
