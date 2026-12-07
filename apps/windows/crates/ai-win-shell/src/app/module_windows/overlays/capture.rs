use super::{DocumentToken, ModuleWindows, media, protect};

impl ModuleWindows {
    pub(crate) fn capture_document_life(
        &self,
        token: DocumentToken,
        endpoint: &ai_win_relay::Endpoint,
    ) -> Result<std::sync::Arc<std::sync::atomic::AtomicBool>, String> {
        let app = self.surfaces_app()?;
        app.imports
            .capture_document_life(&app, token, endpoint)
            .ok_or_else(|| "The capture document expired.".into())
    }

    pub(crate) fn import_long_screenshot(
        &self,
        token: DocumentToken,
        endpoint: &ai_win_relay::Endpoint,
        path: tempfile::TempPath,
    ) -> Result<std::sync::mpsc::Receiver<String>, String> {
        let app = self.surfaces_app()?;
        let (sender, receipt) = std::sync::mpsc::channel();
        app.imports
            .capture(&app, token, endpoint, path, media::Kind::Png, Some(sender))?;
        Ok(receipt)
    }
    pub(crate) fn import_recording(
        &self,
        token: DocumentToken,
        endpoint: &ai_win_relay::Endpoint,
        path: tempfile::TempPath,
    ) -> Result<(), String> {
        let app = self.surfaces_app()?;
        app.imports
            .capture(&app, token, endpoint, path, media::Kind::Mp4, None)
    }

    pub(crate) fn protect_capture_windows(&self) -> Result<(), String> {
        for window in self.surfaces_app()?.windows.all() {
            protect(window.hwnd.get())?;
        }
        Ok(())
    }
}
