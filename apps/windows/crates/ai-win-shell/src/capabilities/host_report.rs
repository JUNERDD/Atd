use super::Host;
use crate::diagnostics;
use serde_json::Value;
use std::path::PathBuf;
use windows::Win32::Foundation::HWND;

impl Host {
    #[cfg(feature = "win11-widgets-board")]
    pub fn widget_board_activation(&self) {
        self.modules.widget_board_activation();
    }

    pub fn open_at_login(&self) -> Option<bool> {
        match self.modules.startup_status() {
            ai_win_core::diagnostics::startup::Startup::Enabled(value) => Some(value),
            ai_win_core::diagnostics::startup::Startup::Unknown(_) => None,
        }
    }

    pub fn widgets_available(&self) -> bool {
        self.modules.widgets_available()
    }

    pub(super) fn report(&self) -> Value {
        let held = self
            .devices
            .held()
            .into_iter()
            .map(|r| format!("{r:?}"))
            .collect();
        diagnostics::report(
            self.health.snapshot(),
            self.ring.borrow().summary("capture_arbiter", held),
            self.modules.startup_status(),
            self.modules.ocr_status(),
        )
    }

    pub fn start_bundle(
        &self,
        owner: HWND,
        method: &str,
        params: &Value,
        reply: ai_win_relay::Responder,
    ) {
        self.diagnostics.start(self, owner, method, params, reply);
    }
    pub(crate) fn diagnostics_input(&self) -> (PathBuf, Value) {
        (self.dir.clone(), self.report())
    }
}
