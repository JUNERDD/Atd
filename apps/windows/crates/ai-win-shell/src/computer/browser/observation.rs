use super::{
    actions, error, managed_chrome,
    operations::{Observation, Target, stale},
    scope::{Scope, checked_url, safe_url},
    worker_process::Worker,
};
use ai_win_driver_kit::computer::{
    browser::page_snapshot as verified_page_snapshot, validation::now_rfc3339 as now,
};
use serde_json::{Value, json};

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
    let raw = page_snapshot(worker, &target.auth.scope, &target.page, operation, stopped)?;
    let url = raw["url"]
        .as_str()
        .and_then(checked_url)
        .ok_or_else(stale)?;
    let id = managed_chrome::new_id()
        .map_err(|_| error("engineFailed", "The browser observation ID is unavailable"))?;
    let record = Observation::from_snapshot(id, &raw)?;
    let at = now();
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
    if record.elements.is_empty() {
        problems.push("treeEmpty")
    }
    let observation = json!({
        "ref": {
            "id": record.id,
            "targetRefId": target.reference["id"],
            "version": record.version,
            "capturedAt": at
        },
        "url": safe_url(url),
        "treeCapturedAt": at,
        "elements": record.elements,
        "problems": problems,
        "capabilities": actions::EFFECTS
    });
    target.observation = Some(record);
    Ok(json!({"kind": "observation", "observation": observation}))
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
    verified_page_snapshot(
        worker,
        page,
        &scope.origins,
        operation,
        &|value| checked_url(value).is_some_and(|url| scope.matches(&url)),
        stopped,
    )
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
