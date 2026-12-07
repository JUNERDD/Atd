use super::ModuleWindows;
use crate::{app::app_loop::App, win32::Surface};
use ai_win_core::{
    capabilities::{
        arbiter::DeviceResource,
        surfaces::{RendererSurface, SurfaceRole},
    },
    localization::Locale,
};
use serde_json::{Value, json};
use std::rc::Rc;
use windows::{
    Win32::UI::WindowsAndMessaging::{
        IDYES, MB_DEFBUTTON2, MB_ICONQUESTION, MB_YESNO, MessageBoxW,
    },
    core::HSTRING,
};

impl ModuleWindows {
    pub(super) fn surfaces_app(&self) -> Result<Rc<App>, String> {
        if self.role != SurfaceRole::Surfaces {
            return Err("Only the native surfaces module may invoke this action.".into());
        }
        self.app()
    }

    pub(crate) fn locale(&self) -> Locale {
        self.app().map(|app| app.language.get()).unwrap_or_default()
    }

    /// A native prompt pumps STA messages. Keep the shared dialog claim through its return.
    pub(crate) fn tray_dialog<T>(&self, present: impl FnOnce() -> T) -> Result<T, String> {
        let app = self.surfaces_app()?;
        let _dialog = app.host.claim(DeviceResource::Dialog)?;
        Ok(present())
    }

    pub(crate) fn open_onboarding(&self) -> Result<(), String> {
        let app = self.surfaces_app()?;
        app.open_guide()
    }

    pub(crate) fn restart_managed_service(&self) -> Result<(), String> {
        let app = self.surfaces_app()?;
        if cfg!(debug_assertions) {
            return Err("The development service is managed by pnpm dev.".into());
        }
        app.supervisor.restart();
        Ok(())
    }

    pub(crate) fn open_panel_modals(&self) -> Result<(), String> {
        self.tray_panel_event("panelModal.open", json!({}))
    }

    pub(crate) fn open_task(&self, task: &str) -> Result<(), String> {
        self.tray_panel_event("task.open", json!({ "taskId":task }))
    }

    fn tray_panel_event(&self, name: &str, payload: Value) -> Result<(), String> {
        let app = self.surfaces_app()?;
        let token = self
            .document(RendererSurface::Panel)
            .ok_or("Panel is starting.")?;
        app.show_panel(true);
        self.send(token, name, payload)?;
        Ok(())
    }

    pub(crate) fn request_quit(&self) -> Result<(), String> {
        let app = self.surfaces_app()?;
        let panel = app.windows.get(&Surface::Panel).ok_or("Panel is closed.")?;
        let locale = app.language.get();
        let title = locale.text("quit.title").unwrap_or("Quit Atd?");
        let body = locale
            .text("windows.tray.quit.body")
            .unwrap_or("Quitting closes the app and interrupts its active operations.");
        let confirmed = self.tray_dialog(|| {
            let _lowered = panel.lower_for_system_panel();
            // SAFETY: Both strings and the panel live until the synchronous modal returns.
            unsafe {
                MessageBoxW(
                    Some(panel.hwnd.get()),
                    &HSTRING::from(body),
                    &HSTRING::from(title),
                    MB_YESNO | MB_ICONQUESTION | MB_DEFBUTTON2,
                )
            }
        })?;
        if confirmed == IDYES && !app.quitting.get() {
            app.exit();
        }
        Ok(())
    }
}
