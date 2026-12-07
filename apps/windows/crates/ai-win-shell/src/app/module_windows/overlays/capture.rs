use super::{DocumentToken, ModuleWindows, media, protect};
use crate::app::module_windows::capture_delivery::{CaptureReservation, Destination, Receipt};

impl ModuleWindows {
    pub(crate) fn capture_document_life(
        &self,
        token: DocumentToken,
        endpoint: &ai_win_relay::Endpoint,
    ) -> Result<std::rc::Rc<CaptureReservation>, String> {
        let app = self.surfaces_app()?;
        app.imports
            .capture_document_life(&app, token, endpoint)
            .ok_or_else(|| "The capture document expired.".into())
    }

    pub(crate) fn capture_preferences(&self) -> Result<std::path::PathBuf, String> {
        Ok(self.surfaces_app()?.data.join("capture-preferences.json"))
    }
    pub(crate) fn capture_folder_allowed(&self, path: &std::path::Path) -> bool {
        self.surfaces_app().is_ok() && crate::win32::fs::is_fixed_drive(path) && path.is_dir()
    }
    pub(crate) fn import_screenshot(
        &self,
        token: DocumentToken,
        endpoint: &ai_win_relay::Endpoint,
        path: tempfile::TempPath,
        destination: Destination,
    ) -> Result<Receipt, String> {
        let app = self.surfaces_app()?;
        app.imports
            .capture(&app, token, endpoint, path, media::Kind::Png, destination)?
            .ok_or("Missing screenshot receipt.".into())
    }
    pub(crate) fn import_recording(
        &self,
        token: DocumentToken,
        endpoint: &ai_win_relay::Endpoint,
        path: tempfile::TempPath,
        keyframes: Vec<tempfile::TempPath>,
    ) -> Result<(), String> {
        let app = self.surfaces_app()?;
        app.imports
            .capture(
                &app,
                token,
                endpoint,
                path,
                media::Kind::Mp4,
                Destination::Recording(keyframes),
            )
            .map(|_| ())
    }

    pub(crate) fn export_capture(
        &self,
        token: DocumentToken,
        endpoint: &ai_win_relay::Endpoint,
        retained: &media::Media,
        attachment: &media::ResultAttachment,
        choose_path: bool,
    ) -> Result<Receipt, String> {
        let app = self.surfaces_app()?;
        if !attachment.current(self)
            || self.document(token.surface()) != Some(token)
            || !endpoint.owner_is_current()
            || !Self::capture_desktop_active()
        {
            return Err("The capture preview expired.".into());
        }
        let kind = retained.kind();
        let folder = if choose_path {
            None
        } else {
            self.selected_capture_folder(kind)?
        };
        let (staged, source) = retained.stage_export()?;
        app.imports
            .capture(
                &app,
                token,
                endpoint,
                staged,
                kind,
                Destination::SaveFromResult {
                    folder,
                    source,
                    origin: attachment.origin_life(),
                },
            )?
            .ok_or("Missing capture save receipt.".into())
    }

    pub(crate) fn protect_capture_windows(&self) -> Result<(), String> {
        for window in self.surfaces_app()?.windows.all() {
            protect(window.hwnd.get())?;
        }
        Ok(())
    }
}
