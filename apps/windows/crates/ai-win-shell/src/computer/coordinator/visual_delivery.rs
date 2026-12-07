use super::super::sharing::{Watch, WatchGuard};
pub(super) use super::frame_proofs::{Guard, Sources};
use super::*;

/// Evidence for exactly this capture, obtained before the provider reads any pixels. The callback
/// may run after the worker has accepted another request and must not query UIA or wait for I/O.
impl Worker {
    pub(super) fn visual_sources(&mut self, ids: &[&str], env: Option<&Value>) -> Sources {
        let mut scopes: Sources = BTreeMap::new();
        for &id in ids {
            let scope = if let Some(t) = self
                .targets
                .get(id)
                .filter(|t| env.is_none_or(|e| t.task == e["taskId"] && t.run == e["runId"]))
            {
                t.visual_guard()
            } else if let Some(b) = self
                .browsers
                .get(id)
                .filter(|b| b.reference["engine"] == "chrome" && env.is_none_or(|e| b.owns(e)))
            {
                // The specific document proof is attached by BrowserSource::frame_guard after
                // the selected extension returns this observation ID.
                let expires = b.expires;
                Some(Arc::new(move || Instant::now() < expires) as Guard)
            } else {
                None
            };
            if let Some(scope) = scope {
                scopes.insert(id.to_owned(), scope);
            }
        }
        if scopes.is_empty() {
            return scopes;
        }
        if self.visual_watch.is_none() {
            self.visual_watch = Watch::new();
        }
        let Some(watch) = self.visual_watch.as_mut() else {
            return Sources::new();
        };
        if watch.start_sample().is_none() {
            return Sources::new();
        }
        let privacy: Arc<WatchGuard> = Arc::new(watch.guard());
        for scope in scopes.values_mut() {
            let lifetime = scope.clone();
            let privacy = privacy.clone();
            *scope = Arc::new(move || privacy.current() && lifetime());
        }
        scopes
    }

    pub(super) fn request_sources(&mut self, op: &Value, env: &Value) -> Sources {
        match op["kind"].as_str() {
            Some("screenContext") => {
                let ids = op["targetRefIds"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .take(4)
                    .collect::<Vec<_>>();
                self.visual_sources(&ids, Some(env))
            }
            Some("observe") => op["targetRef"]["id"]
                .as_str()
                .map(|id| self.visual_sources(&[id], Some(env)))
                .unwrap_or_default(),
            _ => Sources::new(),
        }
    }

    pub(super) fn frame_proofs(&self, frames: &[Value], scopes: &Sources) -> Sources {
        super::frame_proofs::bind(frames, scopes, |frame| {
            self.sharing.frame_guard(std::slice::from_ref(frame))
        })
    }
}
