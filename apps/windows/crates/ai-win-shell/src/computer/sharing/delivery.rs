use serde_json::{Value, json};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Instant,
};

const SOURCE_PREFIX: &str = "share-";

pub(super) type Guard = Arc<dyn Fn() -> bool + Send + Sync>;

#[derive(Clone, Debug)]
pub(super) struct SourceLifetime {
    closed: Arc<AtomicBool>,
    consent: i64,
}

impl SourceLifetime {
    pub(super) fn new(consent: i64) -> Self {
        Self {
            closed: Arc::new(AtomicBool::new(false)),
            consent,
        }
    }

    pub(super) fn closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }

    pub(super) fn revoke(&self) {
        self.closed.store(true, Ordering::Release);
    }

    pub(super) fn cutoff(&self, protection: i64) -> i64 {
        self.consent.max(protection)
    }
}

#[derive(Debug)]
pub(crate) struct WatchGuard {
    stopped: Arc<AtomicBool>,
    observer_stopped: Arc<AtomicBool>,
    generation: &'static AtomicU64,
    expected: u64,
}

impl WatchGuard {
    pub(super) fn new(
        stopped: Arc<AtomicBool>,
        observer_stopped: Arc<AtomicBool>,
        generation: &'static AtomicU64,
        expected: u64,
    ) -> Self {
        Self {
            stopped,
            observer_stopped,
            generation,
            expected,
        }
    }

    pub fn current(&self) -> bool {
        !self.stopped.load(Ordering::Acquire)
            && !self.observer_stopped.load(Ordering::Acquire)
            && self.generation.load(Ordering::Acquire) == self.expected
    }
}

pub(super) fn source_id(id: &str) -> String {
    format!("{SOURCE_PREFIX}{id}")
}

pub(super) fn shared_frame(frame: &Value) -> Option<&str> {
    let id = frame["sourceId"].as_str()?;
    (id.starts_with(SOURCE_PREFIX)
        && matches!(frame["state"].as_str(), Some("frame" | "unchanged")))
    .then_some(id)
}

pub(super) fn guard(
    frames: &[Value],
    expires: Instant,
    watch: Option<WatchGuard>,
    mut source: impl FnMut(&str, u64) -> Option<SourceLifetime>,
) -> Option<Guard> {
    let mut captured = Vec::new();
    for frame in frames {
        let Some(id) = shared_frame(frame) else {
            continue;
        };
        let lifetime = frame["sequence"]
            .as_u64()
            .and_then(|sequence| source(id, sequence));
        let Some(lifetime) = lifetime else {
            return Some(Arc::new(|| false));
        };
        captured.push(lifetime);
    }
    if captured.is_empty() {
        return None;
    }
    Some(Arc::new(move || {
        Instant::now() < expires
            && watch.as_ref().is_some_and(WatchGuard::current)
            && captured.iter().all(|source| !source.closed())
    }))
}

pub(super) fn redact(frame: &mut Value, checked_at: String, reason: &str) {
    *frame = json!({
        "sourceId": frame["sourceId"],
        "label": frame["label"],
        "sequence": frame["sequence"],
        "checkedAt": checked_at,
        "state": "unavailable",
        "reason": reason,
    });
}

pub(super) fn selection_status(id: &str, label: &str, checked_at: String) -> Value {
    // A control acknowledgement announces membership without consuming a frame.
    json!({
        "sourceId": id, "label": label, "sequence": 0, "checkedAt": checked_at,
        "state": "unavailable", "reason": "starting",
    })
}

pub(super) fn cursors<'a>(sources: impl Iterator<Item = &'a str>) -> Vec<Value> {
    // The service uses the sequence of a delivered image when it has one. The fallback
    // advertises membership without claiming a frame omitted by the image budget or redacted later.
    sources
        .map(|id| json!({"sourceId":id,"sequence":0}))
        .collect()
}
