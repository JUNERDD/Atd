//! Native UIA and attended foreground action step planner.

use super::validation::error;
use crate::{
    DriverAXActionKind, DriverElement, DriverPoint, DriverPrimitive, DriverRoute, DriverScrollKind,
    DriverSnapshotResult,
};
use serde_json::Value;

pub fn is_business(step: &Value) -> bool {
    step["kind"] == "click" || (step["kind"] == "press" && step["effect"] == "submit")
}

pub fn locate<'a>(
    snapshot: &'a DriverSnapshotResult,
    locator: &Value,
) -> Result<&'a DriverElement, Value> {
    let obj = locator
        .as_object()
        .filter(|o| !o.is_empty())
        .ok_or_else(|| error("notFound", "Choose an observed element."))?;
    let mut matching = snapshot.elements.iter().filter(|e| {
        obj.iter().all(|(k, v)| match k.as_str() {
            "ref" => v.as_str() == Some(format!("{}.e{}", snapshot.snapshot_id, e.index).as_str()),
            "role" => v.as_str() == Some(e.role.as_str()),
            "label" | "name" => e.label.as_deref() == v.as_str(),
            _ => false,
        })
    });
    let result = matching
        .next()
        .ok_or_else(|| error("notFound", "The observed element is unavailable."))?;
    if matching.next().is_some() {
        return Err(error("ambiguous", "More than one element matched."));
    }
    if result.enabled != Some(true) {
        return Err(error("targetUnavailable", "The control is disabled."));
    }
    Ok(result)
}

pub fn plan(
    step: &Value,
    snapshot: &DriverSnapshotResult,
    fg: bool,
) -> Result<(DriverPrimitive, DriverRoute, bool), Value> {
    let refused = || {
        error(
            "noBackgroundRoute",
            "The selected control has no authorized route for this step.",
        )
    };
    let kind = step["kind"].as_str().ok_or_else(refused)?;
    let keys: &[&str] = match kind {
        "setValue" | "type" => &["kind", "locator", "text"],
        "clear" => &["kind", "locator"],
        "press" if matches!(step["effect"].as_str(), Some("click" | "submit")) => {
            &["kind", "locator", "effect"]
        }
        "scroll" if step.get("measure").is_none_or(|v| v == false) => {
            &["kind", "locator", "amount", "direction", "measure"]
        }
        "key" => &["kind", "locator", "key", "modifiers"],
        "click" => &["kind", "locator", "button", "count"],
        _ => return Err(refused()),
    };
    if step
        .as_object()
        .is_none_or(|o| o.keys().any(|k| !keys.contains(&k.as_str())))
    {
        return Err(refused());
    }
    let el = if matches!(kind, "key" | "type") && step.get("locator").is_none() {
        let mut focused = snapshot
            .elements
            .iter()
            .filter(|e| e.focused == Some(true) && e.enabled == Some(true));
        let first = focused.next().ok_or_else(refused)?;
        if focused.next().is_some() {
            return Err(refused());
        }
        first
    } else {
        locate(snapshot, &step["locator"])?
    };
    let element = format!("{}.e{}", snapshot.snapshot_id, el.index);
    match step["kind"].as_str() {
        Some("setValue" | "clear") => {
            let value = if step["kind"] == "clear" {
                ""
            } else {
                step["text"]
                    .as_str()
                    .filter(|s| !s.is_empty() && s.encode_utf16().count() <= 20000)
                    .ok_or_else(refused)?
            };
            Ok((
                DriverPrimitive::AxSetValue {
                    element,
                    value: value.into(),
                },
                DriverRoute::AxText,
                false,
            ))
        }
        Some("press") => Ok((
            DriverPrimitive::AxAction {
                element,
                action: DriverAXActionKind::Press,
            },
            DriverRoute::AxAction,
            false,
        )),
        Some("scroll") if step["amount"] == 1 => {
            let kind = match step["direction"].as_str() {
                Some("up") => DriverScrollKind::PageUp,
                Some("down") => DriverScrollKind::PageDown,
                Some("left") => DriverScrollKind::PageLeft,
                Some("right") => DriverScrollKind::PageRight,
                _ => return Err(refused()),
            };
            Ok((
                DriverPrimitive::AxScroll {
                    element: Some(element),
                    kind,
                },
                DriverRoute::AxScroll,
                false,
            ))
        }
        Some("click") if fg && step.get("button").is_none_or(|b| b == "left") => {
            let rect = el.frame.ok_or_else(refused)?;
            let count = step
                .get("count")
                .map_or(Some(1), Value::as_i64)
                .ok_or_else(refused)?;
            if !(1..=2).contains(&count) || rect.width <= 0. || rect.height <= 0. {
                return Err(refused());
            }
            Ok((
                DriverPrimitive::Pointer {
                    point: DriverPoint {
                        x: rect.x + rect.width / 2.,
                        y: rect.y + rect.height / 2.,
                    },
                    click_count: count,
                },
                DriverRoute::Pointer,
                true,
            ))
        }
        Some("key") if fg && el.focused == Some(true) => {
            let key = step["key"]
                .as_str()
                .ok_or_else(refused)?
                .to_ascii_lowercase();
            if !matches!(
                key.as_str(),
                "left" | "right" | "up" | "down" | "home" | "end" | "pageup" | "pagedown" | "tab"
            ) || step
                .get("modifiers")
                .is_some_and(|v| v.as_array().is_none_or(|m| !m.is_empty()))
            {
                return Err(refused());
            }
            Ok((
                DriverPrimitive::Keys { chord: key },
                DriverRoute::Keys,
                true,
            ))
        }
        Some("type") if fg && el.focused == Some(true) => {
            let text = step["text"]
                .as_str()
                .filter(|s| !s.is_empty() && s.len() <= 4096 && !s.chars().any(char::is_control))
                .ok_or_else(refused)?;
            Ok((
                DriverPrimitive::Text { text: text.into() },
                DriverRoute::Text,
                true,
            ))
        }
        _ => Err(refused()),
    }
}
