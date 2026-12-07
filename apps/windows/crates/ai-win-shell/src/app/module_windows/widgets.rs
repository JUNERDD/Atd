use super::*;
use ai_win_core::{bridge::generated::widgets::WidgetCatalogAppAppId, localization::Locale};
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment;
use windows::core::HSTRING;

impl ModuleWindows {
    pub(crate) fn widget_environment(&self) -> Result<(ICoreWebView2Environment, Locale), String> {
        if self.role != SurfaceRole::SystemIntegration {
            return Err("This module does not own desktop widgets.".into());
        }
        let app = self.app()?;
        let environment = app
            .renderer_env
            .borrow()
            .clone()
            .ok_or("WebView2 is still starting.")?;
        Ok((environment, app.language.get()))
    }

    pub(crate) fn open_widget_app(&self, id: &str, route: &str) -> Result<(), String> {
        if self.role != SurfaceRole::SystemIntegration || !crate::widgets::valid_route(route) {
            return Err("Invalid desktop widget action.".into());
        }
        WidgetCatalogAppAppId::try_from(id.to_owned())
            .map_err(|_| "Invalid desktop widget app.")?;
        let app = self.app()?;
        if app.relay.endpoint().is_none() {
            let surface = Surface::UserApp(id.to_owned());
            if let Some(window) = app.windows.get(&surface)
                && app.sessions.borrow().contains_key(&surface)
            {
                App::navigate_widget_route(&window, &surface, route);
                app.windows.show(&window, window.takes_foreground());
            } else {
                app.show_panel(true);
            }
            return Ok(());
        }
        let panel = app
            .windows
            .get(&Surface::Panel)
            .ok_or("The shell panel is unavailable.")?;
        app.user_apps.open_from_pin(&panel, id, route);
        Ok(())
    }
}

impl App {
    pub(in crate::app) fn navigate_widget_route(window: &Window, surface: &Surface, route: &str) {
        let Surface::UserApp(id) = surface else {
            return;
        };
        if !crate::widgets::valid_route(route) {
            return;
        }
        let Ok(mut url) = url::Url::parse(&format!("ai-userapp://{id}/index.html")) else {
            return;
        };
        url.set_fragment((route != "/").then_some(route));
        if let Some(composition) = window.composition.borrow().as_ref() {
            // SAFETY: The existing user app's own controller and navigation lock serve the
            // same document. Only its fragment changes and its app origin is retained.
            unsafe {
                if let Ok(view) = composition.controller().CoreWebView2() {
                    let _ = view.Navigate(&HSTRING::from(url.as_str()));
                }
            }
        }
    }
}
