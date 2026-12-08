//! Managed-browser locator and condition resolution.

use super::{BrowserObservation, unsupported_action_error};
use crate::computer::validation::error;
use serde_json::{Value, json};

pub fn validate_locator_shape(locator: &Value) -> Result<(), Value> {
    locator
        .as_object()
        .filter(|spec| !spec.is_empty())
        .map(|_| ())
        .ok_or_else(unsupported_action_error)
}

pub fn validate_condition_shape(
    value: &Value,
    allow_url: &dyn Fn(&str) -> Option<String>,
) -> Result<(), Value> {
    match value["kind"].as_str() {
        Some("enabled") => validate_locator_shape(&value["locator"]),
        Some("textAppears") => value["text"]
            .as_str()
            .filter(|text| !text.is_empty() && text.len() <= 500)
            .map(|_| ())
            .ok_or_else(unsupported_action_error),
        Some("urlMatches") => value["pattern"]
            .as_str()
            .and_then(allow_url)
            .map(|_| ())
            .ok_or_else(unsupported_action_error),
        _ => Err(unsupported_action_error()),
    }
}

pub fn condition_for(
    value: &Value,
    observation: &BrowserObservation,
    fresh: bool,
    allow_ref: bool,
    allow_url: &dyn Fn(&str) -> Option<String>,
) -> Result<Value, Value> {
    let result = match value["kind"].as_str() {
        Some("enabled") => {
            // An `enabled` wait or postcondition targets controls that may start disabled.
            let target = locate(&value["locator"], observation, false, allow_ref)?;
            json!({"kind": "enabled", "ref": target["ref"]})
        }
        Some("textAppears") => {
            let text = value["text"]
                .as_str()
                .filter(|text| !text.is_empty() && text.len() <= 500)
                .ok_or_else(unsupported_action_error)?;
            if fresh {
                let baseline = observation.baseline.as_ref().ok_or_else(|| {
                    error(
                        "staleObservation",
                        "The browser completion baseline expired",
                    )
                })?;
                json!({"kind": "exactTextLine", "text": text, "baselineId": baseline})
            } else {
                json!({"kind": "exactTextLine", "text": text})
            }
        }
        Some("urlMatches") => {
            let url = value["pattern"]
                .as_str()
                .and_then(allow_url)
                .ok_or_else(unsupported_action_error)?;
            json!({"kind": "urlMatches", "pattern": url})
        }
        _ => return Err(unsupported_action_error()),
    };
    Ok(result)
}

pub fn locate<'a>(
    locator: &Value,
    observation: &'a BrowserObservation,
    require_enabled: bool,
    allow_ref: bool,
) -> Result<&'a Value, Value> {
    let spec = locator
        .as_object()
        .filter(|spec| !spec.is_empty())
        .ok_or_else(unsupported_action_error)?;
    if !allow_ref && spec.contains_key("ref") {
        return Err(error(
            "staleObservation",
            "The browser document changed after its observation",
        ));
    }
    let mut matches = observation.elements.iter().filter(|item| {
        (!require_enabled || item["enabled"] == true)
            && spec.iter().all(|(field, value)| {
                let key = match field.as_str() {
                    "role" => "role",
                    "ref" => "ref",
                    "name" | "label" | "placeholder" | "text" => "name",
                    _ => return false,
                };
                value.is_string() && item[key] == *value
            })
    });
    let item = matches.next().ok_or_else(|| {
        error(
            "notFound",
            "No authorized element matches this browser locator",
        )
    })?;
    if matches.next().is_some() {
        return Err(error(
            "ambiguous",
            "More than one browser element matches this locator",
        ));
    }
    Ok(item)
}
