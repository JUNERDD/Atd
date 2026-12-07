mod catalog;
mod menu;

use super::{Action, Island};
use ai_win_core::capabilities::surfaces::DocumentToken;
pub(crate) use catalog::entry;
pub(super) use catalog::replace;
pub(crate) use menu::{Launch, Menu, Outcome};
use serde_json::json;

impl Action {
    pub(super) fn event(name: &'static str) -> Self {
        Self::Event(json!({"action":name}))
    }
}

impl Island {
    pub(super) fn retire_options(&self, token: Option<DocumentToken>) {
        catalog::clear(token);
        if let Some(token) = token {
            self.invalidate(token);
        } else {
            self.warm.take();
            self.current.take();
        }
    }

    pub(super) fn shutdown_options(&self) {
        self.retire_options(None);
    }
}
