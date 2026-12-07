use super::{app_loop::App, renderer};
use crate::win32::{
    Surface, Window,
    dpi_geometry::Size,
    open_system_settings,
    windows::{WindowSpec, choose_placement, set_topmost},
};
use ai_win_core::capabilities::surfaces::RendererSurface;
use ai_win_relay::Responder;
use serde_json::{Value, json};
use std::rc::Rc;
use url::form_urlencoded;

impl App {
    pub fn window_call(
        self: &Rc<Self>,
        window: &Window,
        method: &str,
        params: &Value,
        reply: Responder,
    ) {
        match self.try_window_call(window, method, params) {
            Ok(None) => self.with_system_panel(window, |panel_visible| {
                self.host.start_call_from(
                    &self.caller(window),
                    panel_visible,
                    method,
                    params,
                    reply,
                );
            }),
            Ok(Some(value)) => reply.complete(Ok(value)),
            Err(error) => reply.complete(Err(error)),
        }
    }

    pub(super) fn with_system_panel(&self, window: &Window, run: impl FnOnce(bool)) {
        let _owner = window.lower_for_system_panel();
        let panel = self.windows.get(&Surface::Panel);
        let _panel = panel
            .as_ref()
            .filter(|panel| panel.hwnd.get() != window.hwnd.get())
            .map(|panel| panel.lower_for_system_panel());
        run(panel.is_some_and(|panel| panel.visible()));
    }

    fn try_window_call(
        self: &Rc<Self>,
        window: &Window,
        method: &str,
        params: &Value,
    ) -> Result<Option<Value>, String> {
        let owner = window.hwnd.get();
        match method {
            "app.about" => return Ok(Some(self.updater.about())),
            "app.startup" if window.surface == Surface::Panel => {
                let state = params["state"].as_str().ok_or("Missing startup state.")?;
                if self.background {
                    self.startup_resolved.set(true);
                    return Ok(Some(json!({ "onboardingShown": false })));
                }
                if state == "unavailable" {
                    self.show_panel(false);
                    return Ok(Some(json!({ "onboardingShown": false })));
                }
                if self.startup_resolved.get() {
                    return Ok(Some(json!({ "onboardingShown": false })));
                }
                let show_guide = state == "onboarding";
                if show_guide {
                    self.open_guide()?;
                } else {
                    self.show_panel(true);
                }
                self.startup_resolved.set(true);
                return Ok(Some(json!({ "onboardingShown": show_guide })));
            }
            "app.startup" => return Err("Only the task panel owns startup.".into()),
            "window.show" => self.module_windows.show(RendererSurface::Panel, true)?,
            "window.hide" => self.module_windows.hide(RendererSurface::Panel)?,
            "window.setPinned" => {
                let pinned = params["pinned"].as_bool().ok_or("Missing pinned state.")?;
                self.prefs.borrow_mut().set_pinned(pinned)?;
                if let Some(panel) = self.windows.get(&Surface::Panel) {
                    set_topmost(panel.hwnd.get(), pinned);
                }
                return Ok(Some(json!({ "pinned": pinned })));
            }
            "window.setPlacement" => {
                let placement = choose_placement(&params["placement"])?;
                self.prefs.borrow_mut().set_placement(placement)?;
                return Ok(Some(json!({ "placement": placement })));
            }
            "app.state" => {
                let prefs = self.prefs.borrow();
                return Ok(Some(json!({
                    "pinned": prefs.pinned(),
                    "showInDock": false,
                    "openAtLogin": self.host.open_at_login(),
                    "widgetsAvailable": self.host.widgets_available(),
                    "panelPlacement": prefs.placement(),
                })));
            }
            "settings.open" => {
                self.open_settings(window, params)?;
            }
            "settings.close" => self.close(&Surface::Settings),
            "onboarding.open" => self.open_guide()?,
            "onboarding.settle" if window.surface == Surface::Onboarding => {
                set_topmost(owner, false);
            }
            "onboarding.settle" => return Err("Only the welcome guide can settle itself.".into()),
            "onboarding.close" => {
                self.close(&Surface::Onboarding);
                if params["summon"].as_bool().unwrap_or(false) {
                    self.show_panel(true);
                }
            }
            "view.open" => self.open_view(params)?,
            "diagnostics.restartService" => {
                if cfg!(debug_assertions) {
                    return Ok(Some(json!({
                        "ok": false,
                        "reasonCode": "service_not_managed",
                        "summary": "Start the development service with pnpm dev.",
                    })));
                }
                self.supervisor.restart();
                return Ok(Some(json!({ "ok": true })));
            }
            _ => return Ok(None),
        }
        Ok(Some(json!({})))
    }

    fn open_settings(self: &Rc<Self>, owner: &Window, params: &Value) -> Result<(), String> {
        let section = params["section"].as_str();
        if let Some(result) =
            section.and_then(|section| open_system_settings(owner.hwnd.get(), section))
        {
            return result;
        }
        let destination = params["commandId"]
            .as_str()
            .map(|id| ("commandId", id))
            .or_else(|| section.map(|section| ("section", section)));
        if destination.is_none() {
            return self.module_windows.open_settings(None);
        }
        self.open_settings_route(destination)
    }

    pub(super) fn open_module_settings(
        self: &Rc<Self>,
        section: Option<&str>,
    ) -> Result<(), String> {
        if self.renderer_env.borrow().is_none() {
            return Err("WebView2 is still starting.".into());
        }
        if let Some(window) = self.windows.get(&Surface::Settings) {
            if let Some(section) = section {
                self.send_settings_presentation(
                    &window,
                    "settings.openSection",
                    json!({ "section": section }),
                )?;
            }
            self.windows.show(&window, true);
            return Ok(());
        }
        self.open_settings_route(section.map(|section| ("section", section)))
    }

    fn open_settings_route(
        self: &Rc<Self>,
        destination: Option<(&str, &str)>,
    ) -> Result<(), String> {
        let uri = renderer_route("settings", destination);
        let title = self
            .language
            .get()
            .text("window.settings.title")
            .unwrap_or("Settings");
        self.open_renderer(Surface::Settings, title, None, uri)
    }

    pub fn present_settings(self: &Rc<Self>, request: &Value) -> bool {
        let (key, field, event) = match request["kind"].as_str() {
            Some("plugin") => ("plugin", "pluginId", "settings.openPlugin"),
            Some("pluginReview") => ("review", "previewId", "settings.openPluginReview"),
            _ => return false,
        };
        let Some(id) = request[field].as_str() else {
            return false;
        };
        let payload = json!({ field: id });
        if ai_win_core::bridge::coding::event(event, payload.clone()).is_err() {
            return false;
        }
        if let Some(window) = self.windows.get(&Surface::Settings) {
            if self
                .send_settings_presentation(&window, event, payload)
                .is_err()
            {
                return false;
            }
            self.windows.show(&window, true);
            return true;
        }
        let title = self
            .language
            .get()
            .text("window.settings.title")
            .unwrap_or("Settings");
        let uri = renderer_route("settings", [("section", "extensions"), (key, id)]);
        self.open_renderer(Surface::Settings, title, None, uri)
            .is_ok()
    }

    fn send_settings_presentation(
        &self,
        window: &Window,
        event: &'static str,
        payload: Value,
    ) -> Result<(), String> {
        if window.chrome_ready.get() {
            self.send(&window.surface, event, payload, false);
            return Ok(());
        }
        let mut pending = self.settings_presentations.borrow_mut();
        if pending.len() >= 8 {
            return Err("Settings is still loading. Try again shortly.".into());
        }
        pending.push_back((event, payload));
        Ok(())
    }

    pub fn replay_settings_presentations(&self, window: &Window) {
        if window.surface != Surface::Settings || !window.chrome_ready.get() {
            return;
        }
        let pending = self.settings_presentations.take();
        for (event, payload) in pending {
            self.send(&window.surface, event, payload, false);
        }
    }

    pub(super) fn open_guide(self: &Rc<Self>) -> Result<(), String> {
        let title = self
            .language
            .get()
            .text("window.onboarding.title")
            .unwrap_or("Atd");
        self.open_renderer(
            Surface::Onboarding,
            title,
            None,
            renderer_route("onboarding", None),
        )?;
        if !self.prefs.borrow().pinned()
            && let Some(panel) = self.windows.get(&Surface::Panel)
        {
            self.windows.hide(&panel);
        }
        Ok(())
    }

    fn open_view(self: &Rc<Self>, params: &Value) -> Result<(), String> {
        let task = params["taskId"].as_str().ok_or("Missing task id.")?;
        let call = params["callId"].as_str().ok_or("Missing view id.")?;
        if !valid_call_id(call) {
            return Err("Invalid view id.".into());
        }
        let surface = Surface::View {
            task: task.to_owned(),
            call: call.to_owned(),
        };
        let title = params["title"].as_str().ok_or("Missing view title.")?;
        let size = Size::new(
            params["width"].as_f64().unwrap_or(560.0),
            params["height"].as_f64().unwrap_or(640.0),
        );
        let uri = renderer_route("view", [("task", task), ("call", call)]);
        self.open_renderer(surface, title, Some(size), uri)
    }

    fn open_renderer(
        self: &Rc<Self>,
        surface: Surface,
        title: &str,
        size: Option<Size>,
        uri: String,
    ) -> Result<(), String> {
        if let Some(window) = self.windows.get(&surface) {
            self.windows.show(&window, surface.takes_foreground());
            return Ok(());
        }
        let window = self.make_window(WindowSpec {
            surface: surface.clone(),
            title,
            size,
            minimum: None,
            presentation: Default::default(),
        })?;
        if let Err(error) = renderer::attach(self, &window, uri) {
            self.close(&surface);
            return Err(error);
        }
        self.windows.show(&window, surface.takes_foreground());
        Ok(())
    }
}

fn renderer_route<'a>(kind: &str, pairs: impl IntoIterator<Item = (&'a str, &'a str)>) -> String {
    let query = form_urlencoded::Serializer::new(String::new())
        .extend_pairs(pairs)
        .finish();
    if query.is_empty() {
        format!("ai-app://renderer/#{kind}")
    } else {
        format!("ai-app://renderer/#{kind}?{query}")
    }
}

fn valid_call_id(id: &str) -> bool {
    !id.is_empty()
        && id.chars().count() <= 256
        && id.bytes().all(|b| !b"/\\%".contains(&b))
        && !id.chars().any(char::is_control)
        && id != "."
        && id != ".."
}
