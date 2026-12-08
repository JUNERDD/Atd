//! Managed-browser step and postcondition validation and planning.

use super::{
    BrowserObservation, BrowserTool,
    locators::{condition_for, locate, validate_condition_shape, validate_locator_shape},
    unsupported_action_error,
};
use crate::computer::validation::error;
use serde_json::{Value, json};

pub(super) struct Step {
    pub tool: BrowserTool,
    pub args: Value,
    pub writes: bool,
    pub business: bool,
}

pub(super) fn validate_postcondition<'a>(
    expected: Option<&'a Value>,
    initial: &BrowserObservation,
    business: bool,
    allow_url: &dyn Fn(&str) -> Option<String>,
) -> Result<Option<&'a str>, Value> {
    let Some(condition) = expected else {
        return if business {
            Err(error(
                "unsupported",
                "A browser button requires a fresh exact-text completion condition",
            ))
        } else {
            Ok(None)
        };
    };
    validate_condition_shape(condition, allow_url)?;
    if business {
        let built = condition_for(condition, initial, true, true, allow_url)?;
        if built["kind"] != "exactTextLine" || built["baselineId"].is_null() {
            return Err(error(
                "unsupported",
                "A browser button requires a fresh exact-text completion condition",
            ));
        }
        return Ok(condition["text"].as_str());
    }
    if condition["kind"] == "enabled"
        && condition["locator"]
            .as_object()
            .is_some_and(|spec| spec.contains_key("ref"))
    {
        let _ = locate(&condition["locator"], initial, false, true)?;
    }
    Ok(None)
}

pub(super) fn validate_step_shape(
    step: &Value,
    allow_url: &dyn Fn(&str) -> Option<String>,
    expected_press_text: Option<&str>,
) -> Result<(), Value> {
    match step["kind"].as_str() {
        Some("navigate") => {
            step["url"].as_str().and_then(allow_url).ok_or_else(|| {
                error(
                    "unsupported",
                    "Navigation is outside the authorized website scope",
                )
            })?;
        }
        Some("press") => {
            validate_locator_shape(&step["locator"])?;
            if expected_press_text.is_none() {
                return Err(unsupported_action_error());
            }
        }
        Some("scroll") => {
            if step["measure"] == true {
                return Err(unsupported_action_error());
            }
            step["amount"]
                .as_u64()
                .filter(|size| (1..=20).contains(size))
                .ok_or_else(unsupported_action_error)?;
            step["direction"]
                .as_str()
                .filter(|value| matches!(*value, "up" | "down" | "left" | "right"))
                .ok_or_else(unsupported_action_error)?;
            let locator = step.get("locator").ok_or_else(unsupported_action_error)?;
            validate_locator_shape(locator)?;
        }
        Some("wait") => {
            step["timeoutMs"]
                .as_u64()
                .filter(|ms| (1..=60_000).contains(ms))
                .ok_or_else(unsupported_action_error)?;
            validate_condition_shape(&step["condition"], allow_url)?;
        }
        Some("select") => {
            validate_locator_shape(&step["locator"])?;
            step["option"]
                .as_str()
                .filter(|value| !value.is_empty() && value.len() <= 200)
                .ok_or_else(unsupported_action_error)?;
        }
        _ => return Err(unsupported_action_error()),
    }
    Ok(())
}

pub(super) fn plan_step(
    step: &Value,
    observation: &BrowserObservation,
    base: &Value,
    expected_press_text: Option<&str>,
    allow_url: &dyn Fn(&str) -> Option<String>,
    allow_ref: bool,
) -> Result<Step, Value> {
    let mut args = base.clone();
    let mut business = false;
    let tool = match step["kind"].as_str() {
        Some("navigate") => {
            let url = step["url"].as_str().and_then(allow_url).ok_or_else(|| {
                error(
                    "unsupported",
                    "Navigation is outside the authorized website scope",
                )
            })?;
            args["url"] = json!(url);
            BrowserTool::Navigate
        }
        Some("press") => {
            let item = locate(&step["locator"], observation, true, allow_ref)?;
            if !matches!(
                item["role"].as_str(),
                Some("button" | "checkbox" | "switch" | "tab" | "radio" | "menuitem")
            ) {
                return Err(error(
                    "unsupported",
                    "This browser action requires an ordinary button or control",
                ));
            }
            let expected = expected_press_text.ok_or_else(unsupported_action_error)?;
            args["expectedNewText"] = json!(expected);
            attach(&mut args, item, observation);
            args["requireEnabled"] = json!(true);
            business = true;
            BrowserTool::Press
        }
        Some("scroll") => {
            let locator = step.get("locator").ok_or_else(unsupported_action_error)?;
            let item = locate(locator, observation, true, allow_ref)?;
            attach(&mut args, item, observation);
            args["amount"] = step["amount"].clone();
            args["direction"] = step["direction"].clone();
            BrowserTool::Scroll
        }
        Some("wait") => {
            args["timeoutMs"] = step["timeoutMs"].clone();
            args["condition"] =
                condition_for(&step["condition"], observation, false, allow_ref, allow_url)?;
            BrowserTool::Wait
        }
        Some("select") => {
            let item = locate(&step["locator"], observation, true, allow_ref)?;
            if !matches!(item["role"].as_str(), Some("combobox" | "listbox")) {
                return Err(unsupported_action_error());
            }
            attach(&mut args, item, observation);
            args["label"] = step["option"].clone();
            BrowserTool::Select
        }
        _ => return Err(unsupported_action_error()),
    };
    Ok(Step {
        tool,
        args,
        writes: !matches!(tool, BrowserTool::Wait),
        business,
    })
}

fn attach(args: &mut Value, item: &Value, observation: &BrowserObservation) {
    args["ref"] = item["ref"].clone();
    args["observationVersion"] = json!(observation.version);
}
