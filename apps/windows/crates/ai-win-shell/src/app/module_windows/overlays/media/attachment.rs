use crate::app::module_windows::{ModuleWindows, import_binding::Binding};
use ai_win_core::{bridge::coding, capabilities::surfaces::DocumentToken};
use ai_win_relay::Endpoint;
use serde_json::Value;
use std::sync::Arc;

/// Only the app's authenticated import delivery can create this attachment offer.
pub(crate) struct ResultAttachment {
    binding: Arc<Binding>,
    batch: Batch,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) enum AttachmentStatus {
    #[default]
    Available,
    Added,
    Failed,
}

enum Batch {
    Available(Value),
    Added,
    Failed(Value),
}

impl Batch {
    fn new(batch: Value) -> Result<Self, String> {
        let exactly_one = batch["resources"]
            .as_array()
            .is_some_and(|items| items.len() == 1);
        let only_capture = ["folders", "failures"]
            .into_iter()
            .all(|key| batch[key].as_array().is_some_and(Vec::is_empty));
        if !exactly_one
            || !only_capture
            || coding::event("resources.imported", batch.clone()).is_err()
        {
            return Err("The capture import did not return one attachable resource.".into());
        }
        Ok(Self::Available(batch))
    }

    fn references(&self, file: &Value) -> bool {
        matches!(self, Self::Available(batch) | Self::Failed(batch) if batch["resources"][0] == *file)
    }

    fn send(&mut self, deliver: impl FnOnce(Value) -> bool) {
        let prior = std::mem::replace(self, Self::Added);
        let (Self::Available(value) | Self::Failed(value)) = prior else {
            return;
        };
        if !deliver(value.clone()) {
            *self = Self::Failed(value);
        }
    }

    fn status(&self) -> AttachmentStatus {
        match self {
            Self::Available(_) => AttachmentStatus::Available,
            Self::Added => AttachmentStatus::Added,
            Self::Failed(_) => AttachmentStatus::Failed,
        }
    }
}

impl ResultAttachment {
    pub(in crate::app) fn new(binding: Arc<Binding>, batch: Value) -> Result<Self, String> {
        Ok(Self {
            binding,
            batch: Batch::new(batch)?,
        })
    }

    pub(crate) fn origin_life(&self) -> Arc<std::sync::atomic::AtomicBool> {
        self.binding.live.clone()
    }

    pub(crate) fn current(&self, windows: &ModuleWindows) -> bool {
        self.binding.active()
            && windows.document(self.binding.token.surface()) == Some(self.binding.token)
    }

    pub(crate) fn matches_origin(
        &self,
        token: DocumentToken,
        endpoint: &Endpoint,
        file: &Value,
    ) -> bool {
        self.binding.token == token
            && self.binding.endpoint == *endpoint
            && self.binding.active()
            && self.batch.references(file)
    }

    pub(crate) fn attach(&mut self, windows: &ModuleWindows) {
        self.batch.send(|payload| {
            windows.surfaces_app().is_ok_and(|app| {
                self.binding.endpoint.owner_is_current()
                    && ModuleWindows::capture_desktop_active()
                    && self.binding.deliver(&app, payload)
            })
        });
    }

    pub(crate) fn status(&self) -> AttachmentStatus {
        self.batch.status()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn original_batch() -> Value {
        json!({
            "resources": [{"id":"capture_1","name":"Recording.mp4","size":4096,"type":"video/mp4"}],
            "folders": [],
            "failures": []
        })
    }

    #[test]
    fn only_the_exact_original_validated_resource_can_be_offered() {
        let original = original_batch();
        let value = Batch::new(original.clone()).unwrap();
        assert!(value.references(&original["resources"][0]));
        assert!(!value.references(&json!({"id":"capture_1"})));
        assert!(!value.references(&json!({"id":"capture_2"})));
        let mut modified = original;
        modified["resources"][0]["path"] = json!("private-path");
        assert!(Batch::new(modified).is_err());
        let mut modified = original_batch();
        modified["folders"] = json!([{"id":"folder_1","name":"Other", "path":"C:\\Other"}]);
        assert!(Batch::new(modified).is_err());
    }

    #[test]
    fn failure_retains_the_original_batch_and_success_consumes_it_once() {
        let original = original_batch();
        let mut value = Batch::new(original.clone()).unwrap();
        value.send(|payload| {
            assert_eq!(payload, original);
            false
        });
        assert_eq!(value.status(), AttachmentStatus::Failed);
        value.send(|payload| {
            assert_eq!(payload, original);
            true
        });
        assert_eq!(value.status(), AttachmentStatus::Added);
        value.send(|_| panic!("the capture was already attached"));
    }
}
