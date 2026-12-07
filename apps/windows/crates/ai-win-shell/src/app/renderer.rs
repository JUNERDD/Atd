use super::app_loop::App;
use crate::win32::{Surface, Window, windows::WindowComposition};
use ai_win_core::{
    bridge::coding::RendererMessage, capabilities::surfaces::replayable_event, localization::Locale,
};
use ai_win_relay::{RendererCallbacks, RendererSession, Responder, UserAppSession, environment};
use serde_json::json;
use std::rc::Rc;
use webview2_com::{AcceleratorKeyPressedEventHandler, Microsoft::Web::WebView2::Win32::*};
use windows::Win32::UI::{
    Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_MENU, VK_SHIFT},
    WindowsAndMessaging::GetForegroundWindow,
};

#[derive(Clone)]
pub enum Session {
    Renderer(Rc<RendererSession>),
    UserApp(Rc<UserAppSession>),
}

impl Session {
    pub fn pump(&self) -> Result<(), String> {
        match self {
            Self::Renderer(session) => session.pump(),
            Self::UserApp(session) => session.pump(),
        }
    }
}

pub fn attach(app: &Rc<App>, window: &Rc<Window>, entry_url: String) -> Result<(), String> {
    let environment = app
        .renderer_env
        .borrow()
        .clone()
        .ok_or("WebView2 is still starting.")?;
    let weak = Rc::downgrade(app);
    let target = Rc::downgrade(window);
    let surface = window.surface.clone();
    let hwnd = window.hwnd.get();
    environment::create_renderer_controller(&environment.clone(), hwnd, move |result| {
        let live_window = weak
            .upgrade()
            .zip(target.upgrade())
            .filter(|(app, window)| !app.quitting.get() && app.owns_window(window));
        let Some((app, window)) = live_window else {
            if let Ok((_, controller)) = result {
                // SAFETY: Completion runs on the controller's STA even if the old HWND is gone.
                let _ = unsafe { controller.Close() };
            }
            return;
        };
        let result = result.and_then(|(input, controller)| {
            let composition = if surface == Surface::Onboarding {
                WindowComposition::attach_guide(hwnd, input, controller)?
            } else {
                WindowComposition::attach(hwnd, input, controller)?
            };
            if surface == Surface::Panel {
                install_paste(&window, composition.controller())?;
            }
            window.attach(composition);
            let weak = Rc::downgrade(&app);
            let target = Rc::downgrade(&window);
            let navigation = target.clone();
            let navigation_app = weak.clone();
            let focus_app = weak.clone();
            let focus_window = target.clone();
            let callbacks = RendererCallbacks {
                on_message: Rc::new(move |message, reply| {
                    if let (Some(app), Some(window)) = (weak.upgrade(), target.upgrade()) {
                        if matches!(&message, RendererMessage::Post { method, .. } if method == "bridge.ready") {
                            app.deferred.submit_ready(&app, &window);
                            return;
                        }
                        let queued = app.deferred.submit(
                            &app,
                            &window,
                            (message, reply),
                            |app, window, (message, reply)| {
                                handle(app, window, message, reply);
                            },
                        );
                        if let Err((_, reply)) = queued {
                            reply.error("The Windows shell is busy. Try again shortly.");
                        }
                    }
                }),
                on_navigation: Rc::new(move || {
                    if let (Some(app), Some(window)) =
                        (navigation_app.upgrade(), navigation.upgrade())
                    {
                        window.navigated();
                        app.module_windows.invalidated(&app, &window);
                    }
                }),
                on_keyboard_intent: Rc::new(move || {
                    if let (Some(app), Some(window)) = (focus_app.upgrade(), focus_window.upgrade())
                    {
                        let _ = app.deferred.submit(&app, &window, (), |app, window, ()| {
                            app.windows.activate_clicked_editor(window);
                        });
                    }
                }),
                entry_url,
                wake: app.wake.clone(),
            };
            let composition = window
                .composition
                .borrow()
                .clone()
                .expect("attached controller");
            let session = RendererSession::attach(
                &environment,
                composition.controller(),
                app.relay.clone(),
                app.source.clone(),
                callbacks,
            )?;
            app.sessions
                .borrow_mut()
                .insert(surface.clone(), Session::Renderer(Rc::new(session)));
            window.set_appearance(&app.appearance.borrow(), app.override_dark.get());
            Ok(())
        });
        if let Err(error) = result {
            app.deferred.submit_failure(&app, &window, error.to_string());
        }
    })
    .map_err(|error| error.to_string())
}

fn handle(app: &Rc<App>, window: &Rc<Window>, message: RendererMessage, reply: Responder) {
    match message {
        RendererMessage::Call { method, params, .. } => {
            if matches!(
                method.as_str(),
                "diagnostics.previewBundle" | "diagnostics.exportBundle"
            ) {
                let _owner = window.lower_for_system_panel();
                let panel = app.windows.get(&Surface::Panel);
                let _panel = panel
                    .as_ref()
                    .filter(|panel| panel.hwnd.get() != window.hwnd.get())
                    .map(|panel| panel.lower_for_system_panel());
                app.host
                    .start_bundle(window.hwnd.get(), &method, &params, reply);
                return;
            }
            let Some(reply) = app.handle_user_app_call(window, &method, &params, reply) else {
                return;
            };
            match app.window_call(window, &method, &params) {
                Ok(value) => {
                    reply.result(value);
                }
                Err(error) => {
                    reply.error(&error);
                }
            }
        }
        RendererMessage::Post { method, params } => match method.as_str() {
            "onboarding.surface" => window.guide_surface(params),
            "window.dragRegions" => {
                window.update_drag(&params);
                app.replay_settings_presentations(window);
            }
            "language.set"
                if window.surface == Surface::Panel || window.surface == Surface::Settings =>
            {
                if let Some(locale) = params["language"]
                    .as_str()
                    .and_then(Locale::from_renderer_language)
                {
                    app.set_shell_language(locale);
                }
            }
            "appearance.set"
                if window.surface == Surface::Panel || window.surface == Surface::Settings =>
            {
                let next = params["appearance"].as_str().map(|value| value == "dark");
                if app.override_dark.replace(next) != next {
                    app.module_windows.appearance_changed(app);
                }
                app.refresh_appearance();
            }
            "pluginTheme.set"
                if window.surface == Surface::Panel || window.surface == Surface::Settings =>
            {
                app.user_apps.set_theme(app, params["theme"].clone());
            }
            _ => {
                let _ = app.host.post_from(&app.caller(window), &method, &params);
            }
        },
    }
}

pub(super) fn replay(app: &App, window: &Window) {
    let surface = &window.surface;
    let hwnd = window.hwnd.get();
    let system = app.appearance.borrow().clone();
    // SAFETY: The foreground handle is sampled while this window remains alive.
    let active = unsafe { GetForegroundWindow() == hwnd };
    app.send(surface, "window.active", json!({"active":active}), true);
    app.send(
        surface,
        "window.visibility",
        json!({"visible":window.visible()}),
        true,
    );
    app.send(
        surface,
        "appearance.system",
        json!({"accentColor":system.accent,"liquidGlass":false}),
        true,
    );
    app.send(
        surface,
        "accessibility.reduceTransparency",
        json!({"reduce":system.reduce_transparency}),
        true,
    );
    app.user_apps.replay(app, surface);
    if *surface == Surface::Panel {
        app.send(surface, "files.drag", app.imports.state(), true);
    }
    for (key, value) in app.states.borrow().iter() {
        app.send(surface, key, value.clone(), true);
    }
    if *surface == Surface::Onboarding || matches!(surface, Surface::View { .. }) {
        window.mark_ready();
    }
    app.module_windows.ready(app, window);
}

pub fn persistent_event(key: &str) -> bool {
    replayable_event(key)
}

fn install_paste(
    window: &Rc<Window>,
    controller: &ICoreWebView2Controller,
) -> windows::core::Result<()> {
    let window = Rc::downgrade(window);
    let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, event| {
        if let (Some(window), Some(event)) = (window.upgrade(), event) {
            let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
            let mut key = 0;
            // SAFETY: Accelerator args are valid on this COM callback and the key APIs simply
            // sample modifier state from the current STA's input queue.
            unsafe {
                event.KeyEventKind(&mut kind)?;
                event.VirtualKey(&mut key)?;
                if kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                    && key == u32::from(b'V')
                    && GetKeyState(i32::from(VK_CONTROL.0)) < 0
                    && GetKeyState(i32::from(VK_MENU.0)) >= 0
                    && GetKeyState(i32::from(VK_SHIFT.0)) >= 0
                    && window.request_paste()
                {
                    event.SetHandled(true)?;
                }
            }
        }
        Ok(())
    }));
    let mut token = 0;
    // SAFETY: Controller remains on its STA and owns the handler until Close.
    unsafe { controller.add_AcceleratorKeyPressed(&handler, &mut token) }
}
