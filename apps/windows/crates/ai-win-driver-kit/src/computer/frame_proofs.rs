//! Per-source delivery proof binding for multi-source visual context frames.

use serde_json::Value;
use std::{collections::BTreeMap, sync::Arc};

pub type Guard = Arc<dyn Fn() -> bool + Send + Sync>;
pub type Sources = BTreeMap<String, Guard>;

/// Keep proof with each source for independent paint, or combine all proofs when a single
/// service reply contains more than one source. Never infer permission from a missing proof.
pub fn bind(
    frames: &[Value],
    scopes: &Sources,
    shared: impl Fn(&Value) -> Option<Guard>,
) -> Sources {
    frames
        .iter()
        .filter_map(|frame| {
            if !matches!(frame["state"].as_str(), Some("frame" | "unchanged")) {
                return None;
            }
            let id = frame["sourceId"].as_str().unwrap_or_default();
            let valid = shared(frame)
                .or_else(|| scopes.get(id).cloned())
                .unwrap_or_else(|| Arc::new(|| false));
            Some((id.to_owned(), valid))
        })
        .collect()
}
