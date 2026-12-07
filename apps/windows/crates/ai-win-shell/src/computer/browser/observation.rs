use super::{
    actions, error, managed_chrome,
    operations::{Observation, Target, checked, stale},
    scope::{Scope, checked_url, protected_element, safe_url},
    worker_process::{Tool, Worker},
};
use serde_json::{Value, json};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

pub(super) fn admit_tree_request(op: &Value) -> Result<(), Value> {
    if !op["surfaceRefId"].is_null() || !op["region"].is_null() {
        return Err(error(
            "unsupported",
            "The browser observes only its authorized page",
        ));
    }
    // The worker cannot attest protected or unknown focus at the instant of capture.
    // A visual-only request does not authorize starting a worker or collecting a tree.
    if op["include"]["tree"] != true {
        return Err(error(
            "unsupported",
            "Managed browser screenshots require a browser worker that can verify protected focus",
        ));
    }
    Ok(())
}

pub(super) fn observe(
    worker: &mut Worker,
    target: &mut Target,
    op: &Value,
    operation: &str,
    stopped: &dyn Fn() -> bool,
) -> Result<Value, Value> {
    let raw = verified_snapshot(worker, target, operation, stopped)?;
    let url = raw["url"]
        .as_str()
        .and_then(checked_url)
        .ok_or_else(stale)?;
    let version = raw["observationVersion"]
        .as_u64()
        .filter(|version| *version > 0)
        .ok_or_else(stale)?;
    let id = managed_chrome::new_id()
        .map_err(|_| error("engineFailed", "The browser observation ID is unavailable"))?;
    let at = OffsetDateTime::now_utc().format(&Rfc3339).map_err(|_| {
        error(
            "engineFailed",
            "The browser observation time is unavailable",
        )
    })?;
    let elements = raw["elements"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(safe_element)
        .take(300)
        .collect::<Vec<_>>();
    let mut problems = Vec::new();
    if op["include"]["screenshot"] == true {
        problems.push("screenshotUnavailable")
    }
    if op["include"]["text"] == true {
        problems.push("textUnavailable")
    }
    if raw["truncated"] == true {
        problems.push("treeTruncated")
    }
    if elements.is_empty() {
        problems.push("treeEmpty")
    }
    let observation = json!({
        "ref":{"id":id,"targetRefId":target.reference["id"],"version":version,"capturedAt":at},
        "url":safe_url(url),"treeCapturedAt":at,
        "elements":elements,
        "problems":problems,"capabilities":actions::EFFECTS
    });
    let baseline = raw["baselineId"]
        .as_str()
        .filter(|id| id.len() <= 64)
        .map(str::to_owned);
    target.observation = Some(Observation {
        id,
        version,
        elements,
        baseline,
    });
    Ok(json!({"kind":"observation","observation":observation}))
}

pub(super) fn verified_snapshot(
    worker: &mut Worker,
    target: &Target,
    operation: &str,
    stopped: &dyn Fn() -> bool,
) -> Result<Value, Value> {
    let raw = page_snapshot(worker, &target.auth.scope, &target.page, operation, stopped)?;
    if raw["navigationGeneration"] != target.reference["browser"]["navigationGeneration"] {
        return Err(stale());
    }
    Ok(raw)
}

pub(super) fn page_snapshot(
    worker: &mut Worker,
    scope: &Scope,
    page: &str,
    operation: &str,
    stopped: &dyn Fn() -> bool,
) -> Result<Value, Value> {
    // Validate the selected page identity and path before a tree read. The worker rechecks the
    // allowed origins during the read; a changed page never leaves the shell boundary.
    let list = worker
        .call(Tool::ListPages, json!({"operationId":operation}), stopped)
        .map_err(|failure| error("engineFailed", failure.message))?;
    checked(&list)?;
    let on_rule = |value: &Value| {
        value
            .as_str()
            .and_then(checked_url)
            .is_some_and(|url| scope.matches(&url))
    };
    if list["pages"].as_array().is_none_or(|pages| {
        !pages.iter().any(|item| {
            item["pageId"] == page && item["openerId"].is_null() && on_rule(&item["url"])
        })
    }) {
        return Err(stale());
    }
    let raw = worker.call(Tool::Observe, json!({
        "pageId":page,"allowedOrigins":scope.origins,"screenshot":false,"operationId":operation,
    }), stopped).map_err(|failure| error("engineFailed", failure.message))?;
    checked(&raw)?;
    if !on_rule(&raw["url"])
        || raw["navigationGeneration"]
            .as_u64()
            .is_none_or(|version| version == 0)
    {
        return Err(stale());
    }
    Ok(raw)
}

fn safe_element(item: &Value) -> Option<Value> {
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
    let mut safe = json!({"ref":reference,"role":role,"enabled":item["enabled"] == true});
    if let Some(name) = item["name"].as_str() {
        safe["name"] = json!(name.chars().take(200).collect::<String>());
    }
    if item["focused"] == true {
        safe["focused"] = json!(true);
    }
    Some(safe)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_visual_only_request_cannot_authorize_collecting_a_browser_tree() {
        let only_visual = json!({"include":{"tree":false,"screenshot":true,"text":false}});
        assert_eq!(
            admit_tree_request(&only_visual).unwrap_err()["code"],
            "unsupported"
        );

        let tree_and_visual = json!({"include":{"tree":true,"screenshot":true,"text":false}});
        assert!(admit_tree_request(&tree_and_visual).is_ok());
        let region = json!({"include":{"tree":true,"screenshot":true,"text":false}, "region":{}});
        assert!(admit_tree_request(&region).is_err());
    }
}
