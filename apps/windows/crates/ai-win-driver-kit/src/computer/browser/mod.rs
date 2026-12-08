//! Portable managed-browser snapshot validation, locator resolution, step execution, and
//! locked-desktop operation admission shared with `ai-win-shell`.

pub mod actions;
pub mod locators;
mod plan;
#[cfg(test)]
mod policy_tests;
#[cfg(test)]
mod tests;

use super::validation::error;
use serde_json::{Value, json};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BrowserTool {
    ListPages,
    Observe,
    Press,
    Scroll,
    Wait,
    Navigate,
    Select,
    OpenPage,
}

impl BrowserTool {
    pub fn name(self) -> &'static str {
        match self {
            Self::ListPages => "list_pages",
            Self::Observe => "observe",
            Self::Press => "press",
            Self::Scroll => "scroll",
            Self::Wait => "wait",
            Self::Navigate => "navigate",
            Self::Select => "select",
            Self::OpenPage => "open_page",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BrowserCallError {
    pub message: &'static str,
    /// The JSON-RPC request may have already reached the worker.
    pub uncertain: bool,
}

pub trait BrowserClient {
    fn call(
        &mut self,
        tool: BrowserTool,
        args: Value,
        stopped: &dyn Fn() -> bool,
    ) -> Result<Value, BrowserCallError>;
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BrowserObservation {
    pub id: String,
    pub version: u64,
    pub elements: Vec<Value>,
    pub baseline: Option<String>,
}

impl BrowserObservation {
    pub fn from_snapshot(id: String, raw: &Value) -> Result<Self, Value> {
        let version = raw["observationVersion"]
            .as_u64()
            .filter(|version| *version > 0)
            .ok_or_else(stale_target_error)?;
        let baseline = raw["baselineId"]
            .as_str()
            .filter(|value| !value.is_empty() && value.len() <= 64)
            .map(str::to_owned);
        Ok(Self {
            id,
            version,
            elements: safe_elements(raw),
            baseline,
        })
    }
}

/// Admits a managed-browser operation against cancellation and Windows desktop lock state.
/// Target `release` is a cleanup/revocation path and must succeed while the desktop is locked.
pub fn admit_operation(kind: &str, stopped: bool, interactive: bool) -> Result<(), Value> {
    if stopped {
        return Err(error("cancelled", "The browser operation was cancelled"));
    }
    if kind != "release" && !interactive {
        return Err(error(
            "needsPermission",
            "The Windows desktop is locked or unavailable",
        ));
    }
    Ok(())
}

pub fn stale_target_error() -> Value {
    error(
        "targetChanged",
        "This browser reference or its authorization has changed",
    )
}

pub fn unsupported_action_error() -> Value {
    error(
        "unsupported",
        "This action is outside the managed browser's supported operation set",
    )
}

pub fn check_worker_reply(raw: &Value) -> Result<(), Value> {
    if raw["ok"] == true {
        return Ok(());
    }
    let code = raw["error"]["code"]
        .as_str()
        .filter(|code| {
            matches!(
                *code,
                "staleObservation"
                    | "notFound"
                    | "ambiguous"
                    | "targetChanged"
                    | "unsupported"
                    | "timeout"
                    | "cancelled"
            )
        })
        .unwrap_or("engineFailed");
    // The worker may include the page's contents in an error. Keep the error class and
    // supply local text so page data is not returned as an execution diagnostic.
    Err(error(
        code,
        "The approved browser operation could not complete",
    ))
}

/// Verifies the bound page handle is still present, non-popup, and on-scope, then reads a live
/// snapshot. Target identity is bound by page handle and scope, not by an initial
/// `navigationGeneration`, so in-scope navigations remain observable and verifiable.
pub fn page_snapshot(
    client: &mut impl BrowserClient,
    page: &str,
    origins: &[String],
    operation: &str,
    url_in_scope: &dyn Fn(&str) -> bool,
    stopped: &dyn Fn() -> bool,
) -> Result<Value, Value> {
    let list = client
        .call(
            BrowserTool::ListPages,
            json!({"operationId": operation}),
            stopped,
        )
        .map_err(|failure| error("engineFailed", failure.message))?;
    check_worker_reply(&list)?;
    let on_rule = |value: &Value| value.as_str().is_some_and(url_in_scope);
    if list["pages"].as_array().is_none_or(|pages| {
        !pages.iter().any(|item| {
            item["pageId"] == page && item["openerId"].is_null() && on_rule(&item["url"])
        })
    }) {
        return Err(stale_target_error());
    }
    let raw = client
        .call(
            BrowserTool::Observe,
            json!({
                "pageId": page,
                "allowedOrigins": origins,
                "screenshot": false,
                "operationId": operation,
            }),
            stopped,
        )
        .map_err(|failure| error("engineFailed", failure.message))?;
    check_worker_reply(&raw)?;
    if !on_rule(&raw["url"])
        || raw["navigationGeneration"]
            .as_u64()
            .is_none_or(|version| version == 0)
    {
        return Err(stale_target_error());
    }
    Ok(raw)
}

pub fn sensitive_name(value: &str) -> bool {
    let compact: String = value
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .flat_map(char::to_lowercase)
        .collect();
    [
        "password",
        "passcode",
        "secret",
        "token",
        "apikey",
        "authorization",
        "credential",
        "cookie",
        "otp",
        "signin",
        "login",
        "payment",
        "cardnumber",
        "securitycode",
    ]
    .iter()
    .any(|word| compact.contains(word))
}

pub fn protected_element(element: &Value) -> bool {
    element["value"].as_str() == Some("[masked]")
        || element["value"].as_str() == Some("•••")
        || element["role"].as_str().is_some_and(sensitive_name)
        || element["name"].as_str().is_some_and(sensitive_name)
        || element["name"].as_str().is_some_and(|name| {
            ["密码", "令牌", "验证码", "口令", "登录"]
                .iter()
                .any(|word| name.contains(word))
        })
        || element["value"].as_str().is_some_and(|value| {
            !value.is_empty() && value.chars().all(|ch| matches!(ch, '•' | '●' | '*'))
        })
}

pub fn safe_element(item: &Value) -> Option<Value> {
    let reference = item["ref"].as_str()?;
    let role = item["role"].as_str()?;
    if reference.len() > 128
        || reference.is_empty()
        || role.is_empty()
        || role.len() > 64
        || !reference.bytes().all(|b| b.is_ascii_digit() || b == b'.')
        || protected_element(item)
    {
        return None;
    }
    let mut safe = json!({"ref": reference, "role": role, "enabled": item["enabled"] == true});
    if let Some(name) = item["name"].as_str() {
        safe["name"] = json!(name.chars().take(200).collect::<String>());
    }
    if item["focused"] == true {
        safe["focused"] = json!(true);
    }
    Some(safe)
}

pub fn safe_elements(raw: &Value) -> Vec<Value> {
    raw["elements"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(safe_element)
        .take(300)
        .collect()
}
