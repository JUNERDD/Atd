pub(super) mod import_binding;
use super::{app_loop::App, renderer::Session};
use crate::win32::{Surface, SystemAppearance, Window};
use ai_win_core::capabilities::surfaces::{
    DocumentToken, NativeSurface, RendererSurface, SurfaceChange, SurfaceLifecycle, SurfaceRole,
    SurfaceStates, document_event, valid_settings_section,
};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    rc::{Rc, Weak},
};
use windows::Win32::{Foundation::HWND, UI::HiDpi::GetDpiForWindow};

#[derive(Debug)]
pub(crate) struct Caller {
    pub owner: HWND,
    pub surface: Surface,
    pub document: u64,
    pub token: Option<DocumentToken>,
}

#[derive(Default)]
struct Windows {
    app: Weak<App>,
    lifecycle: SurfaceLifecycle,
    states: SurfaceStates,
}

/// Scoped STA access to fixed renderer surfaces. Holding the façade does not keep the application
/// alive. Workers post results to their module's inbox and wake the STA before using it.
#[derive(Clone, Default)]
pub(crate) struct ModuleWindows {
    shared: Rc<RefCell<Windows>>,
    role: SurfaceRole,
}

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
        if !self.role.opens_settings() {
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

    pub(super) fn bind(&self, app: &Rc<App>) {
        self.shared.borrow_mut().app = Rc::downgrade(app);
    }

    pub(super) fn opened(&self, app: &App, window: &Window) {
        self.update(app, &window.surface, |tracker, surface| {
            tracker.open(surface, window.visible());
        });
    }

    pub(super) fn closed(&self, app: &App, surface: &Surface) {
        if *surface == Surface::Panel {
            app.imports.invalidate();
        }
        self.update(app, surface, SurfaceLifecycle::close);
    }

    pub(super) fn invalidated(&self, app: &App, window: &Window) {
        if app.owns_window(window) {
            if window.surface == Surface::Panel {
                app.imports.invalidate();
            }
            self.update(app, &window.surface, SurfaceLifecycle::invalidate);
        }
    }

    pub(super) fn visibility(&self, app: &App, surface: &Surface, visible: bool) {
        self.update(app, surface, |tracker, surface| {
            tracker.visibility(surface, visible)
        });
    }

    pub(super) fn display_changed(&self, app: &App, surface: &Surface) {
        self.update(app, surface, SurfaceLifecycle::display_changed);
    }

    pub(super) fn appearance_changed(&self, app: &App) {
        self.shared.borrow_mut().lifecycle.appearance_changed();
        (app.wake)();
    }

    fn update(
        &self,
        app: &App,
        surface: &Surface,
        update: impl FnOnce(&mut SurfaceLifecycle, RendererSurface),
    ) {
        if let Some(surface) = fixed(surface) {
            update(&mut self.shared.borrow_mut().lifecycle, surface);
            (app.wake)();
        }
    }

    pub(super) fn ready(&self, app: &App, window: &Window) {
        let Some(surface) = fixed(&window.surface) else {
            return;
        };
        self.shared.borrow_mut().lifecycle.ready(surface);
        if let Some(session) = renderer_session(app, &window.surface) {
            for event in self.shared.borrow().states.replay(surface) {
                session.state(event.clone());
            }
        }
        // Deferred already left the WebView callback. Providers must see this token before
        // subsequent renderer calls use it and before they could start cancellable work.
        self.dispatch(app);
    }

    pub(super) fn dispatch(&self, app: &App) {
        let events = self.shared.borrow_mut().lifecycle.drain();
        for event in events {
            let current = {
                let lifecycle = &self.shared.borrow().lifecycle;
                match event.change {
                    SurfaceChange::Invalidated(_) | SurfaceChange::Closed => true,
                    SurfaceChange::Ready(token) => lifecycle.is_current(token),
                    _ => lifecycle.instance(event.surface) == Some(event.instance),
                }
            };
            if current {
                app.host.surface_event(event);
            }
        }
    }
}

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

pub(super) fn fixed(surface: &Surface) -> Option<RendererSurface> {
    match surface {
        Surface::Panel => Some(RendererSurface::Panel),
        Surface::Settings => Some(RendererSurface::Settings),
        Surface::Onboarding => Some(RendererSurface::Onboarding),
        _ => None,
    }
}

impl From<RendererSurface> for Surface {
    fn from(value: RendererSurface) -> Self {
        match value {
            RendererSurface::Panel => Self::Panel,
            RendererSurface::Settings => Self::Settings,
            RendererSurface::Onboarding => Self::Onboarding,
        }
    }
}

fn renderer_session(app: &App, surface: &Surface) -> Option<Rc<ai_win_relay::RendererSession>> {
    match app.sessions.borrow().get(surface)? {
        Session::Renderer(session) => Some(session.clone()),
        Session::UserApp(_) => None,
    }
}
