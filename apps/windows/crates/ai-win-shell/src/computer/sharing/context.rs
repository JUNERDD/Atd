#[cfg(test)]
use super::Envelope;
use super::{ReadScope, SharedCapture, Sharing};
use ai_win_core::capabilities::arbiter::DeviceArbiter;
use ai_win_driver_kit::computer::{read_capture::Current, screen_context::SharingSession};
use serde_json::Value;
use std::sync::Arc;

impl SharingSession for Sharing {
    fn devices(&self) -> &DeviceArbiter {
        &self.devices
    }

    fn lease(&self) -> Option<&SharedCapture> {
        self.lease.as_ref()
    }

    fn task_id(&self) -> &str {
        &self.task
    }

    fn run_id(&self) -> &str {
        &self.run
    }

    fn any_source_live(&self) -> Current {
        let sources: Vec<_> = self
            .sources
            .values()
            .map(|source| source.lifetime())
            .collect();
        Arc::new(move || sources.iter().any(|s| !s.closed()))
    }

    fn maintain(&mut self) {
        Sharing::maintain(self);
    }

    fn sample(&mut self, after: &Value) -> Vec<Value> {
        Sharing::sample(self, after)
    }

    fn shared_cursors(&self) -> Vec<Value> {
        Sharing::shared_cursors(self)
    }
}

impl Sharing {
    pub fn read_scope(&self, include_shared: bool) -> ReadScope {
        SharingSession::read_scope(self, include_shared)
    }

    #[cfg(test)]
    pub fn context(&mut self, op: &Value, env: &Envelope) -> Value {
        SharingSession::context(self, op, &env.task_id, &env.run_id)
    }
}
