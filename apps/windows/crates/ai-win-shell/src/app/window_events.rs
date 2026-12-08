use super::{app_loop::App, module_windows::fixed, renderer::Session};
use crate::win32::{
    Surface, SystemAppearance, Window, WindowEvent, dpi_geometry::constrain, system_menu,
    windows::monitor_of,
};
use ai_win_core::{
    bridge::coding,
    capabilities::surfaces::{RendererSurface, panel_event, replayable_event},
    localization::Locale,
};
use serde_json::{Value, json};
use std::rc::Rc;
use windows::Win32::{
    Foundation::RECT,
    UI::WindowsAndMessaging::{GetWindowRect, IsZoomed},
};

impl App {
    pub fn on_window_event(self: &Rc<Self>, window: &Window, event: WindowEvent) {
        if !self.owns_window(window) {
            return;
        }
        let surface = &window.surface;
        match event {
            WindowEvent::Close if *surface == Surface::Panel => {
                let _ = self.module_windows.hide(RendererSurface::Panel);
            }
            WindowEvent::Close => self.close(surface),
            WindowEvent::Quit => self.exit(),
            WindowEvent::DpiChanged => self.module_windows.display_changed(self, surface),
            WindowEvent::DisplayChanged => {
                self.module_windows.display_changed(self, surface);
                if let Some(monitor) = monitor_of(window.hwnd.get()) {
                    if *surface == Surface::Onboarding {
                        self.windows.place(window, monitor.screen);
                    } else {
                        let hwnd = window.hwnd.get();
                        let mut bounds = RECT::default();
                        // SAFETY: HWND is the live window and RECT is writable on the owning STA.
                        if unsafe {
                            !IsZoomed(hwnd).as_bool() && GetWindowRect(hwnd, &mut bounds).is_ok()
                        } {
                            self.windows
                                .place(window, constrain(monitor.work, bounds.into()));
                        }
                    }
                }
            }
            WindowEvent::AppearanceChanged => self.refresh_appearance(),
            WindowEvent::PositionChanged if *surface == Surface::Panel => {
                // SAFETY: HWND is still in its sizing callback on this STA.
                let maximized = unsafe { IsZoomed(window.hwnd.get()).as_bool() };
                if !maximized
                    && let Err(error) = self.prefs.borrow_mut().remember(window.hwnd.get())
                {
                    eprintln!("Window placement could not be saved: {error}");
                }
            }
            WindowEvent::PositionChanged => {}
            WindowEvent::Active(active) => {
                self.send(surface, "window.active", json!({ "active": active }), true);
                self.user_apps.update_window_state(self, surface);
            }
            WindowEvent::Visibility(visible) => {
                self.module_windows.visibility(self, surface, visible);
                self.send(
                    surface,
                    "window.visibility",
                    json!({ "visible": visible }),
                    true,
                );
                self.user_apps.update_window_state(self, surface);
            }
            WindowEvent::Files(event) if *surface == Surface::Panel => {
                self.imports.event(self, event)
            }
            WindowEvent::Files(_) => {}
        }
    }

    pub fn set_shell_language(&self, locale: Locale) {
        self.language.set(locale);
        if let Some(panel) = self.windows.get(&Surface::Panel) {
            system_menu::localize_quit(
                panel.hwnd.get(),
                locale.text("menu.quit").unwrap_or("Quit Atd"),
            );
        }
        self.user_apps.refresh_theme(self);
    }

    pub fn refresh_appearance(&self) {
        let system = SystemAppearance::read();
        let changed = self.appearance.replace(system.clone()) != system;
        if changed {
            self.module_windows.appearance_changed(self);
        }
        for window in self.windows.all() {
            window.set_appearance(&system, self.override_dark.get());
        }
        self.broadcast(
            "appearance.system",
            json!({"accentColor":system.accent,"liquidGlass":false}),
            true,
        );
        self.broadcast(
            "accessibility.reduceTransparency",
            json!({"reduce":system.reduce_transparency}),
            true,
        );
        self.user_apps.refresh_theme(self);
        for window in self.windows.all() {
            if matches!(window.surface, Surface::UserApp(_) | Surface::Plugin { .. }) {
                self.user_apps.update_window_state(self, &window.surface);
            }
        }
    }

    pub fn send(&self, surface: &Surface, key: &str, value: Value, state: bool) {
        if key == "text.writeOffer" && (!state || *surface != Surface::Panel) {
            return;
        }
        if panel_event(key) {
            if !state
                && *surface == Surface::Panel
                && let Some(token) = self.module_windows.document(RendererSurface::Panel)
            {
                let _ = self.module_windows.send(token, key, value);
            }
            return;
        }
        if state
            && replayable_event(key)
            && let Some(surface) = fixed(surface)
        {
            let _ = self.module_windows.publish_state(surface, key, value);
            return;
        }
        let session = self.sessions.borrow().get(surface).cloned();
        if let Some(Session::Renderer(session)) = session
            && let Ok(event) = coding::event(key, value)
        {
            if state {
                session.state(event);
            } else {
                session.event(event);
            }
        }
    }

    pub fn broadcast(&self, key: &str, value: Value, state: bool) {
        if state && replayable_event(key) && key != "text.writeOffer" {
            let _ = self.module_windows.broadcast_state(self, key, value);
            return;
        }
        for window in self.windows.all() {
            self.send(&window.surface, key, value.clone(), state);
        }
    }
}
