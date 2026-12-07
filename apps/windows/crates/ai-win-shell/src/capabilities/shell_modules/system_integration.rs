use super::{Domain, ShellModules};

impl ShellModules {
    pub fn startup_status(&self) -> ai_win_core::diagnostics::startup::Startup {
        self.entries
            .iter()
            .filter(|e| e.domain == Domain::SystemIntegration)
            .find_map(|e| e.ext.startup_status())
            .unwrap_or(ai_win_core::diagnostics::startup::Startup::Unknown(
                "provider_unavailable",
            ))
    }

    pub fn ocr_status(&self) -> ai_win_core::diagnostics::readiness::OcrLanguages {
        self.entries
            .iter()
            .filter(|entry| entry.domain == Domain::SystemIntegration)
            .find_map(|entry| entry.ext.ocr_status())
            .unwrap_or(ai_win_core::diagnostics::readiness::OcrLanguages::PackageIdentityUnknown)
    }

    pub fn widgets_available(&self) -> bool {
        self.entries
            .iter()
            .any(|e| e.domain == Domain::SystemIntegration && e.ext.widgets_available())
    }

    #[cfg(feature = "win11-widgets-board")]
    pub fn widget_board_activation(&self) {
        for entry in self
            .entries
            .iter()
            .filter(|entry| entry.domain == Domain::SystemIntegration)
        {
            entry.ext.widget_board_activation();
        }
    }
}
