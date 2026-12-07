use super::{
    actions::unsupported,
    error,
    operations::{Observation, Target},
    scope::checked_url,
};
use serde_json::{Value, json};

pub(super) fn condition_for(
    value: &Value,
    target: &Target,
    observation: &Observation,
    fresh: bool,
) -> Result<Value, Value> {
    let result = match value["kind"].as_str() {
        Some("enabled") => {
            json!({"kind":"enabled","ref":locate(&value["locator"],observation)?["ref"]})
        }
        Some("textAppears") => {
            let text = value["text"]
                .as_str()
                .filter(|text| !text.is_empty() && text.len() <= 500)
                .ok_or_else(unsupported)?;
            if fresh {
                let baseline = observation.baseline.as_ref().ok_or_else(|| {
                    error(
                        "staleObservation",
                        "The browser completion baseline expired",
                    )
                })?;
                json!({"kind":"exactTextLine","text":text,"baselineId":baseline})
            } else {
                json!({"kind":"exactTextLine","text":text})
            }
        }
        Some("urlMatches") => {
            let url = value["pattern"]
                .as_str()
                .and_then(checked_url)
                .filter(|url| target.auth.scope.matches(url))
                .ok_or_else(unsupported)?;
            json!({"kind":"urlMatches","pattern":url.as_str()})
        }
        _ => return Err(unsupported()),
    };
    Ok(result)
}

pub(super) fn locate<'a>(
    locator: &Value,
    observation: &'a Observation,
) -> Result<&'a Value, Value> {
    let spec = locator
        .as_object()
        .filter(|spec| !spec.is_empty())
        .ok_or_else(unsupported)?;
    let mut matches = observation.elements.iter().filter(|item| {
        item["enabled"] == true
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
