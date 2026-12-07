use ai_win_driver_kit::{DriverElement, DriverSnapshotResult};
use serde_json::Value;
use std::time::Duration;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Check {
    Held,
    Absent,
    Unknown,
}

pub(super) struct Outcome<'a> {
    pub condition: Option<Condition<'a>>,
    pub input_steps: &'a [Value],
    pub terminal_wait: bool,
    pub wait: Duration,
}

pub(super) fn prepare<'a>(
    action: &'a Value,
    steps: &'a [Value],
    baseline: &DriverSnapshotResult,
    business: bool,
) -> Result<Outcome<'a>, &'static str> {
    let wait_only = steps.len() == 1 && steps[0]["kind"] == "wait";
    let declaration = action.get("postcondition").or_else(|| {
        if wait_only {
            steps[0].get("condition")
        } else {
            None
        }
    });
    if business && declaration.is_none() {
        return Err("A click or submit needs a verifiable selected-window postcondition.");
    }
    let condition = declaration
        .map(|declared| Condition::parse(declared, baseline))
        .transpose()?;
    if business && let Some(condition) = &condition {
        match condition.check(baseline) {
            Check::Held => {
                return Err("The selected window already showed the expected result before input.");
            }
            Check::Unknown => {
                return Err(
                    "The original observation cannot establish whether the expected result was already present.",
                );
            }
            Check::Absent => {}
        }
    }
    let mut terminal_wait = false;
    let mut wait = Duration::from_millis(900);
    let mut input_steps = steps;
    if let Some(last) = steps.last().filter(|step| step["kind"] == "wait") {
        let matching = declaration.is_some_and(|declared| last.get("condition") == Some(declared));
        if !matching || last.as_object().is_none_or(|fields| fields.len() != 3) {
            return Err("A final native wait must repeat the exact supported postcondition.");
        }
        let millis = last["timeoutMs"]
            .as_u64()
            .filter(|value| (1..=30_000).contains(value))
            .ok_or("The native wait needs a valid timeout.")?;
        terminal_wait = true;
        wait = Duration::from_millis(millis);
        input_steps = &steps[..steps.len() - 1];
    }
    if input_steps.iter().any(|step| step["kind"] == "wait") {
        return Err("A native wait can only follow the input steps.");
    }
    Ok(Outcome {
        condition,
        input_steps,
        terminal_wait,
        wait,
    })
}

pub(super) enum Condition<'a> {
    Text(&'a str),
    Enabled(Match<'a>),
}

pub(super) enum Match<'a> {
    Semantic(&'a Value),
    Observed { identifier: String, role: String },
}

impl<'a> Condition<'a> {
    fn parse(value: &'a Value, baseline: &DriverSnapshotResult) -> Result<Self, &'static str> {
        let unsupported = || "Use textAppears with a full visible line or enabled with an observed control. Native value, URL, menu, and regional conditions are unavailable.";
        if value.as_object().is_none_or(|fields| fields.len() != 2) {
            return Err(unsupported());
        }
        match value["kind"].as_str() {
            Some("textAppears") => value["text"]
                .as_str()
                .map(str::trim)
                .filter(|text| {
                    !text.is_empty()
                        && text.chars().count() <= 500
                        && !text.chars().any(char::is_control)
                })
                .map(Self::Text)
                .ok_or_else(unsupported),
            Some("enabled") => {
                let locator = &value["locator"];
                let fields = locator
                    .as_object()
                    .filter(|object| !object.is_empty())
                    .ok_or_else(unsupported)?;
                if let Some(reference) = locator["ref"].as_str().filter(|_| fields.len() == 1) {
                    let index = reference
                        .strip_prefix(baseline.snapshot_id.as_str())
                        .and_then(|suffix| suffix.strip_prefix(".e"))
                        .and_then(|index| index.parse::<usize>().ok())
                        .ok_or(
                            "The enabled condition names an element outside this observation.",
                        )?;
                    let element = baseline
                        .elements
                        .iter()
                        .find(|element| element.index == index)
                        .ok_or("The enabled condition names an unavailable element.")?;
                    let identifier = element.identifier.as_ref().filter(|id| !id.is_empty())
                        .ok_or("The enabled condition needs a stable observed control; use an exact role and label.")?;
                    return Ok(Self::Enabled(Match::Observed {
                        identifier: identifier.clone(),
                        role: element.role.clone(),
                    }));
                }
                if fields.iter().all(|(key, value)| {
                    matches!(key.as_str(), "role" | "name" | "label")
                        && value
                            .as_str()
                            .is_some_and(|text| !text.is_empty() && text.chars().count() <= 200)
                }) {
                    Ok(Self::Enabled(Match::Semantic(locator)))
                } else {
                    Err(unsupported())
                }
            }
            _ => Err(unsupported()),
        }
    }

    pub(super) fn check(&self, snapshot: &DriverSnapshotResult) -> Check {
        if snapshot.truncated
            || snapshot.degraded_reason.is_some()
            || snapshot.elements.is_empty()
            || snapshot
                .elements
                .iter()
                .any(|element| element.role == "AXStaticText" && visibility(element).is_none())
        {
            return Check::Unknown;
        }
        match self {
            Self::Text(text) => {
                // The driver excludes protected and foreign UI and marks descriptor failures.
                // Only a complete, visible static line can satisfy a text condition.
                let mut status = Check::Absent;
                for element in &snapshot.elements {
                    if element.role == "AXStaticText"
                        && visibility(element) == Some(true)
                        && element
                            .label
                            .as_deref()
                            .is_some_and(|label| label.lines().any(|line| line.trim() == *text))
                    {
                        match result_label(element, &snapshot.elements) {
                            Some(true) => return Check::Held,
                            Some(false) => (),
                            None => status = Check::Unknown,
                        }
                    }
                }
                status
            }
            Self::Enabled(locator) => {
                let mut candidates = snapshot
                    .elements
                    .iter()
                    .filter(|element| locator.matches(element));
                let Some(element) = candidates.next() else {
                    return Check::Absent;
                };
                if candidates.next().is_some() {
                    return Check::Unknown;
                }
                match (element.enabled, visibility(element)) {
                    (Some(true), Some(true)) => Check::Held,
                    (Some(_), Some(_)) => Check::Absent,
                    _ => Check::Unknown,
                }
            }
        }
    }

    pub(super) fn summary(&self, verified: bool) -> &'static str {
        match (self, verified) {
            (Self::Text(_), true) => "The expected result text was visible in the selected window.",
            (Self::Text(_), false) => {
                "The expected result text did not appear in the selected window."
            }
            (Self::Enabled(_), true) => {
                "The expected control was visible and enabled in the selected window."
            }
            (Self::Enabled(_), false) => "The expected control did not become visible and enabled.",
        }
    }
}

impl Match<'_> {
    fn matches(&self, element: &DriverElement) -> bool {
        match self {
            Self::Observed { identifier, role } => {
                element.identifier.as_ref() == Some(identifier) && element.role == *role
            }
            Self::Semantic(locator) => locator.as_object().is_some_and(|fields| {
                fields.iter().all(|(key, value)| match key.as_str() {
                    "role" => value.as_str() == Some(element.role.as_str()),
                    "name" | "label" => value.as_str() == element.label.as_deref(),
                    _ => false,
                })
            }),
        }
    }
}

fn result_label<'a>(mut element: &'a DriverElement, elements: &'a [DriverElement]) -> Option<bool> {
    loop {
        if element.subrole.as_deref() == Some("AXEditableTextDescendant")
            || matches!(
                element.role.as_str(),
                "AXTextField" | "AXTextArea" | "AXComboBox"
            )
            || element
                .settable_attributes
                .iter()
                .any(|key| key == "AXValue")
        {
            return Some(false);
        }
        match element.parent_index {
            None if element.index == 0 => return Some(true),
            Some(index) if index < element.index => {
                element = elements.get(index).filter(|parent| parent.index == index)?;
            }
            _ => return None,
        }
    }
}

fn visibility(element: &DriverElement) -> Option<bool> {
    if element.offscreen? {
        return Some(false);
    }
    let frame = element.frame?;
    (frame.x.is_finite()
        && frame.y.is_finite()
        && frame.width.is_finite()
        && frame.height.is_finite()
        && frame.width > 0.0
        && frame.height > 0.0)
        .then_some(true)
}
