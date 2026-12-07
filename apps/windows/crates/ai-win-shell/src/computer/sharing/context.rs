use super::{ReadScope, Sharing};
use serde_json::{Value, json};
use std::sync::Arc;

impl Sharing {
    pub fn read_scope(&self, include_shared: bool) -> ReadScope {
        if include_shared && let Some(owner) = &self.lease {
            let sources: Vec<_> = self
                .sources
                .values()
                .map(|source| source.lifetime())
                .collect();
            return owner.scope(Arc::new(move || sources.iter().any(|s| !s.closed())));
        }
        ReadScope::independent(&self.devices)
    }

    pub fn context(&mut self, op: &Value, env: &Value) -> Value {
        self.maintain();
        let same = env["runId"].as_str() == Some(self.run.as_str())
            && env["taskId"].as_str() == Some(self.task.as_str());
        let (sources, cursor) = if same && op["includeShared"] == true {
            let sources = self
                .sample(&Value::Null)
                .into_iter()
                .take(op["limit"].as_u64().unwrap_or(0).min(4) as usize)
                .collect::<Vec<_>>();
            (sources, self.shared_cursors())
        } else {
            (Vec::new(), Vec::new())
        };
        json!({"kind":"screenContext","sources":sources,"sharedSources":cursor})
    }
}
