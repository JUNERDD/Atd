pub(crate) mod capture_delivery;
#[cfg(windows)]
mod compose_files;
#[cfg(windows)]
pub(super) mod drop_content;
#[cfg(windows)]
pub(super) mod import_binding;
#[cfg(windows)]
mod lifecycle;
#[cfg(all(test, not(windows)))]
#[allow(dead_code)]
#[path = "module_windows/overlays/media/range.rs"]
mod media_range_portable_tests;
#[cfg(windows)]
pub(crate) mod overlays;
#[cfg(windows)]
mod panel_read;
#[cfg(windows)]
mod tray;
#[cfg(windows)]
mod widgets;
#[cfg(windows)]
use {
    super::{app_loop::App, renderer::Session},
    crate::win32::{Surface, SystemAppearance, Window},
    ai_win_core::capabilities::surfaces::{
        DocumentToken, NativeSurface, RendererSurface, SurfaceChange, SurfaceLifecycle,
        SurfaceRole, SurfaceStates, document_event, valid_settings_section,
    },
    serde_json::{Value, json},
    std::{
        cell::RefCell,
        path::PathBuf,
        rc::{Rc, Weak},
    },
    windows::Win32::{Foundation::HWND, UI::HiDpi::GetDpiForWindow},
};

#[cfg(windows)]
pub(in crate::app) fn fixed(surface: &Surface) -> Option<RendererSurface> {
    match surface {
        Surface::Panel => Some(RendererSurface::Panel),
        Surface::Settings => Some(RendererSurface::Settings),
        Surface::Onboarding => Some(RendererSurface::Onboarding),
        _ => None,
    }
}

#[cfg(windows)]
impl From<RendererSurface> for Surface {
    fn from(value: RendererSurface) -> Self {
        match value {
            RendererSurface::Panel => Self::Panel,
            RendererSurface::Settings => Self::Settings,
            RendererSurface::Onboarding => Self::Onboarding,
        }
    }
}

#[cfg(windows)]
#[derive(Debug)]
pub(crate) struct Caller {
    pub owner: HWND,
    pub surface: Surface,
    pub document: u64,
    pub token: Option<DocumentToken>,
}

#[cfg(windows)]
#[derive(Default)]
struct Windows {
    rendering: overlays::ResultStyle,
    panel_read: panel_read::PanelRead,
    app: Weak<App>,
    lifecycle: SurfaceLifecycle,
    states: SurfaceStates,
}

/// Scoped STA access to fixed renderer surfaces. Holding the façade does not keep the application
/// alive. Workers post results to their module's inbox and wake the STA before using it.
#[cfg(windows)]
#[derive(Clone, Default)]
pub(crate) struct ModuleWindows {
    shared: Rc<RefCell<Windows>>,
    role: SurfaceRole,
}

#[cfg(windows)]
impl ModuleWindows {
    fn scoped(&self, role: SurfaceRole) -> Self {
        Self {
            shared: self.shared.clone(),
            role: self.role.restrict(role),
        }
    }

    pub(crate) fn for_surfaces(&self) -> Self {
        self.scoped(SurfaceRole::Surfaces)
    }

    pub(crate) fn for_computer(&self) -> Self {
        self.scoped(SurfaceRole::Computer)
    }

    pub(crate) fn for_system_integration(&self) -> Self {
        self.scoped(SurfaceRole::SystemIntegration)
    }

    pub(crate) fn allows(&self, surface: RendererSurface) -> bool {
        self.role.observes(surface)
    }

    fn app(&self) -> Result<Rc<App>, String> {
        self.shared
            .borrow()
            .app
            .upgrade()
            .filter(|app| !app.quitting.get())
            .ok_or_else(|| "The renderer window host is unavailable.".into())
    }

    pub(crate) fn owner(
        &self,
        surface: RendererSurface,
    ) -> Result<NativeSurface<HWND, SystemAppearance>, String> {
        if !self.allows(surface) {
            return Err("This module cannot access the target renderer window.".into());
        }
        let app = self.app()?;
        let window = app
            .windows
            .get(&surface.into())
            .ok_or("The target renderer window is closed.")?;
        let instance = self
            .shared
            .borrow()
            .lifecycle
            .instance(surface)
            .ok_or("The target renderer window is closed.")?;
        let hwnd = window.hwnd.get();
        if hwnd.is_invalid() {
            return Err("The target renderer window is closed.".into());
        }
        // SAFETY: The HWND belongs to the window manager and is live on this STA.
        let dpi = unsafe { GetDpiForWindow(hwnd) };
        let mut appearance = app.appearance.borrow().clone();
        appearance.dark = app.override_dark.get().unwrap_or(appearance.dark);
        Ok(NativeSurface {
            hwnd,
            instance,
            dpi,
            visible: window.visible(),
            appearance,
        })
    }

    pub(crate) fn show(&self, surface: RendererSurface, activate: bool) -> Result<(), String> {
        let (app, window) = self.window_for_visibility(surface)?;
        if surface == RendererSurface::Panel {
            app.show_panel(activate);
        } else {
            app.windows
                .show(&window, activate && window.takes_foreground());
        }
        Ok(())
    }

    pub(crate) fn hide(&self, surface: RendererSurface) -> Result<(), String> {
        let (app, window) = self.window_for_visibility(surface)?;
        app.windows.hide(&window);
        Ok(())
    }

    fn window_for_visibility(
        &self,
        surface: RendererSurface,
    ) -> Result<(Rc<App>, Rc<Window>), String> {
        if !self.role.changes_visibility(surface) {
            return Err("This module cannot change visibility of the target window.".into());
        }
        let app = self.app()?;
        let window = app
            .windows
            .get(&surface.into())
            .filter(|window| !window.hwnd.get().is_invalid())
            .ok_or("The target renderer window is closed.")?;
        Ok((app, window))
    }

    pub(crate) fn open_settings(&self, section: Option<&str>) -> Result<(), String> {
        if !self.role.opens_settings_section(section) {
            return Err("This module cannot open Settings.".into());
        }
        if section.is_some_and(|section| !valid_settings_section(section)) {
            return Err("Unknown Settings section.".into());
        }
        self.app()?.open_module_settings(section)
    }

    pub(crate) fn open_plugin_settings(&self, id: &str) -> Result<(), String> {
        if !self.role.opens_settings() {
            return Err("This module cannot open Settings.".into());
        }
        if !self
            .app()?
            .present_settings(&json!({ "kind": "plugin", "pluginId": id }))
        {
            return Err("Plugin Settings could not be opened.".into());
        }
        Ok(())
    }

    pub(crate) fn document(&self, surface: RendererSurface) -> Option<DocumentToken> {
        self.allows(surface)
            .then(|| self.shared.borrow().lifecycle.document(surface))
            .flatten()
    }

    pub(crate) fn admits(&self, caller: &Caller) -> bool {
        let (Some(surface), Some(token)) = (fixed(&caller.surface), caller.token) else {
            return false;
        };
        if self.document(surface) != Some(token) {
            return false;
        }
        self.app()
            .ok()
            .and_then(|app| app.windows.get(&caller.surface))
            .is_some_and(|window| {
                !caller.owner.is_invalid()
                    && window.hwnd.get() == caller.owner
                    && window.document.get() == caller.document
            })
    }

    pub(crate) fn send(
        &self,
        token: DocumentToken,
        name: &str,
        payload: Value,
    ) -> Result<(), String> {
        let app = self.app()?;
        let event = document_event(
            &self.shared.borrow().lifecycle,
            self.role,
            token,
            name,
            payload,
        )?;
        let target = token.surface().into();
        let session = renderer_session(&app, &target).ok_or("The target renderer is starting.")?;
        if !session.document_event(event) {
            return Err("The target renderer document is no longer ready.".into());
        }
        Ok(())
    }

    pub(crate) fn publish_state(
        &self,
        surface: RendererSurface,
        name: &str,
        payload: Value,
    ) -> Result<(), String> {
        let app = self.app()?;
        let updated = self
            .shared
            .borrow_mut()
            .states
            .update(self.role, surface, name, payload)?;
        if let Some(event) = updated
            && let Some(session) = renderer_session(&app, &surface.into())
        {
            session.state(event);
        }
        Ok(())
    }

    pub(in crate::app) fn broadcast_state(
        &self,
        app: &App,
        name: &str,
        payload: Value,
    ) -> Result<(), String> {
        let updated = self
            .shared
            .borrow_mut()
            .states
            .update_broadcast(self.role, name, payload)?;
        if let Some(event) = updated {
            for window in app.windows.all() {
                if let Some(session) = renderer_session(app, &window.surface) {
                    session.state(event.clone());
                }
            }
        }
        Ok(())
    }

    pub(crate) fn capture_desktop_active() -> bool {
        crate::hotkeys::keyboard_handoff::on_input_desktop()
    }

    pub(crate) fn selected_capture_folder(
        &self,
        kind: overlays::media::Kind,
    ) -> Result<Option<PathBuf>, String> {
        let path = self.capture_preferences()?;
        Ok(crate::capture::preferences::selected_folder(
            &path,
            kind.image(),
        ))
    }
}

#[cfg(windows)]
impl App {
    pub(super) fn owns_window(&self, window: &Window) -> bool {
        !window.hwnd.get().is_invalid()
            && self
                .windows
                .get(&window.surface)
                .is_some_and(|owned| std::ptr::eq(&*owned, window))
    }

    pub(super) fn caller(&self, window: &Window) -> Caller {
        Caller {
            owner: window.hwnd.get(),
            surface: window.surface.clone(),
            document: window.document.get(),
            token: fixed(&window.surface).and_then(|surface| self.module_windows.document(surface)),
        }
    }
}

#[cfg(windows)]
fn renderer_session(app: &App, surface: &Surface) -> Option<Rc<ai_win_relay::RendererSession>> {
    match app.sessions.borrow().get(surface)? {
        Session::Renderer(session) => Some(session.clone()),
        Session::UserApp(_) => None,
    }
}
