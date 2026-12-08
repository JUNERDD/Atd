use super::{
    app_loop::App, app_runtime::Runtime, renderer::Session, user_apps::OpenAttempt,
    user_bridge::callbacks, user_profile::clear_profile,
};
use crate::win32::{
    Surface, Window,
    windows::{WindowComposition, WindowSpec},
};
use ai_win_core::capabilities::identifiers::{valid_runtime_id, valid_surface};
use ai_win_relay::{Responder, UserAppSession, environment};
use serde_json::{Value, json};
use std::{
    rc::{Rc, Weak},
    time::Instant,
};
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller;
use windows::Win32::{Foundation::HWND, UI::WindowsAndMessaging::GetForegroundWindow};

impl App {
    pub fn handle_user_app_call(
        self: &Rc<Self>,
        owner: &Rc<Window>,
        method: &str,
        params: &Value,
        reply: Responder,
    ) -> Option<Responder> {
        match method {
            "userApp.open" | "userApp.close" | "userApp.clearData" => {
                let Some(id) = params["appId"].as_str().filter(|id| valid_app_id(id)) else {
                    reply.error("Invalid user app id.");
                    return None;
                };
                let id = id.to_owned();
                match method {
                    "userApp.open"
                        if self
                            .windows
                            .get(&Surface::UserAppProfile(id.clone()))
                            .is_some() =>
                    {
                        reply.error("This app's data is being cleared. Try again shortly.");
                    }
                    "userApp.open" => self.user_apps.open(owner, Surface::UserApp(id), reply),
                    "userApp.close" => {
                        self.close(&Surface::UserApp(id));
                        reply.result(json!({}));
                    }
                    _ => clear_profile(self, id, reply),
                }
            }
            "pluginSurface.open" | "pluginSurface.close" => {
                let Some(surface) = plugin_surface(params) else {
                    reply.error("Invalid plugin surface id.");
                    return None;
                };
                if method == "pluginSurface.open" {
                    self.user_apps.open(owner, surface, reply);
                } else {
                    self.close(&surface);
                    reply.result(json!({}));
                }
            }
            _ => return Some(reply),
        }
        None
    }
}

#[derive(Clone)]
pub(super) struct Requester {
    window: Weak<Window>,
    document: u64,
    foreground: HWND,
}

impl Requester {
    pub(super) fn new(window: &Rc<Window>) -> Self {
        Self {
            window: Rc::downgrade(window),
            document: window.document.get(),
            // SAFETY: Reading the desktop foreground handle borrows no Rust memory.
            foreground: unsafe { GetForegroundWindow() },
        }
    }

    pub(super) fn current(&self, app: &App) -> bool {
        self.window.upgrade().is_some_and(|window| {
            app.owns_window(&window) && window.document.get() == self.document
        })
    }

    pub(super) fn note_replaced(&mut self, replaced: Option<HWND>) {
        if !self.foreground.is_invalid() && replaced == Some(self.foreground) {
            // SAFETY: Reading the desktop foreground handle borrows no Rust memory.
            self.foreground = unsafe { GetForegroundWindow() };
        }
    }

    pub(super) fn same_foreground(&self) -> bool {
        // SAFETY: Reading the desktop foreground handle borrows no Rust memory.
        let current = unsafe { GetForegroundWindow() };
        (!self.foreground.is_invalid() && current == self.foreground)
            || (!current.is_invalid()
                && self
                    .window
                    .upgrade()
                    .is_some_and(|window| window.hwnd.get() == current))
    }
}

pub(super) fn advance_open(app: &App, surface: &Surface, open: OpenAttempt) {
    if app.user_apps.attempt(surface, open.serial).is_none() {
        return;
    }
    let window = open
        .destination
        .as_ref()
        .and_then(|(window, _)| window.upgrade());
    let live = window.as_ref().filter(|window| app.owns_window(window));
    let mut result = if open.deadline <= Instant::now() {
        Some(Err("Opening the window timed out.".into()))
    } else if !open.requester.current(app) {
        Some(Err("The requesting page is no longer open.".into()))
    } else if open.destination.is_some() && live.is_none() {
        Some(Err("The window was closed before it opened.".into()))
    } else {
        open.failure.clone().map(Err)
    };

    if result.is_none()
        && live.is_some()
        && let Some(Session::UserApp(session)) = app.sessions.borrow().get(surface)
    {
        result = session.take_open_result();
    }
    let Some(result) = result else { return };
    let opened = result.is_ok();
    app.user_apps.finish(surface, open.serial, result);
    if let Some(window) = live {
        if opened && let Some((_, revision)) = open.destination.as_ref() {
            window.mark_ready();
            app.user_apps.opened(app, surface.clone(), revision.clone());
            present_surface(app, window, surface, Some(&open));
        } else {
            app.close(surface);
        }
    }
}

fn present_surface(app: &App, window: &Window, surface: &Surface, open: Option<&OpenAttempt>) {
    if let Some(route) = open.and_then(|open| open.pin_route.as_deref()) {
        App::navigate_widget_route(window, surface, route);
    }
    let activate =
        window.takes_foreground() || open.is_some_and(|open| open.requester.same_foreground());
    app.windows.show(window, activate);
    app.user_apps.update_window_state(app, surface);
}

pub(super) fn show_runtime(app: &Rc<App>, surface: Surface, runtime: Runtime, serial: u64) {
    if let Surface::UserApp(id) = &surface
        && app
            .windows
            .get(&Surface::UserAppProfile(id.clone()))
            .is_some()
    {
        app.user_apps.finish(
            &surface,
            serial,
            Err("This app's data is being cleared. Try again shortly.".into()),
        );
        return;
    }
    if app.user_apps.revision(&surface).as_ref() == Some(&runtime.revision)
        && let Some(window) = app.windows.get(&surface)
    {
        let attempt = app.user_apps.attempt(&surface, serial);
        present_surface(app, &window, &surface, attempt.as_ref());
        app.user_apps.finish(&surface, serial, Ok(()));
        return;
    }
    let replaced = app.windows.get(&surface).map(|window| window.hwnd.get());
    if replaced.is_some() {
        app.sessions.borrow_mut().remove(&surface);
        app.windows.close(&surface);
        app.user_apps.closed_revision(app, &surface);
    }
    let spec = WindowSpec {
        surface: surface.clone(),
        title: &runtime.title,
        size: Some(runtime.size),
        minimum: Some(runtime.minimum),
        presentation: runtime.presentation,
    };
    let window = match app.make_window(spec) {
        Ok(window) => window,
        Err(error) => {
            app.user_apps.finish(&surface, serial, Err(error));
            return;
        }
    };
    app.user_apps.bind(
        &surface,
        serial,
        &window,
        runtime.revision.clone(),
        replaced,
    );
    // The native loading window can be closed while WebView2 is still being prepared.
    app.windows.show(&window, false);
    start_webview(app, &window, runtime, serial);
}

fn start_webview(app: &Rc<App>, window: &Rc<Window>, runtime: Runtime, serial: u64) {
    let id = runtime.content.app_id().to_owned();
    let owner = Rc::downgrade(app);
    let target = Rc::downgrade(window);
    let start = environment::create_user_app_environment(&app.data, &id.clone(), move |result| {
        let Some((app, window)) = live_window(&owner, &target, serial) else {
            return;
        };
        let start = result.and_then(|env| {
            let hwnd = window.hwnd.get();
            let owner = Rc::downgrade(&app);
            let target = Rc::downgrade(&window);
            environment::create_user_app_controller(
                &env.clone(),
                hwnd,
                &id.clone(),
                move |result| {
                    let Some((app, window)) = live_window(&owner, &target, serial) else {
                        if let Ok((_, controller)) = result {
                            close_controller(&controller);
                        }
                        return;
                    };
                    let attached = result.and_then(|(input, controller)| {
                        let composition =
                            WindowComposition::attach(hwnd, input, controller.clone())
                                .inspect_err(|_| close_controller(&controller))?;
                        window.attach(composition);
                        let session = UserAppSession::attach(
                            &env,
                            &controller,
                            app.relay.clone(),
                            runtime.content,
                            callbacks(&app, &window, id),
                        )?;
                        app.sessions
                            .borrow_mut()
                            .insert(window.surface.clone(), Session::UserApp(Rc::new(session)));
                        window.set_appearance(&app.appearance.borrow(), app.override_dark.get());
                        app.user_apps.send_theme(&app, &window.surface);
                        app.user_apps.update_window_state(&app, &window.surface);
                        Ok(())
                    });
                    if let Err(error) = attached {
                        startup_failed(&app, &window, serial, error.to_string());
                    }
                },
            )
        });
        if let Err(error) = start {
            startup_failed(&app, &window, serial, error.to_string());
        }
    });
    if let Err(error) = start {
        startup_failed(app, window, serial, error.to_string());
    }
}

fn live_window(
    owner: &Weak<App>,
    target: &Weak<Window>,
    serial: u64,
) -> Option<(Rc<App>, Rc<Window>)> {
    let app = owner.upgrade()?;
    let window = target.upgrade()?;
    if app.quitting.get() || !app.owns_window(&window) {
        return None;
    }
    let attempt = app.user_apps.attempt(&window.surface, serial)?;
    if attempt.deadline <= Instant::now() || !attempt.requester.current(&app) {
        (app.wake)();
        return None;
    }
    Some((app, window))
}

fn startup_failed(app: &App, window: &Window, serial: u64, error: String) {
    app.user_apps.fail(&window.surface, serial, error);
    (app.wake)();
}

pub(super) fn close_controller(controller: &ICoreWebView2Controller) {
    // SAFETY: This cleanup is called from the controller's creation callback on its own STA.
    let _ = unsafe { controller.Close() };
}

pub(super) fn finish(reply: &std::cell::RefCell<Option<Responder>>, result: Result<(), String>) {
    if let Some(reply) = reply.take() {
        reply_open(reply, result);
    }
}

pub(super) fn reply_open(reply: Responder, result: Result<(), String>) {
    reply.complete(result.map(|()| json!({})));
}

fn valid_app_id(id: &str) -> bool {
    id.strip_prefix("app-").is_some_and(|name| {
        name.len() == 10
            && name
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
    })
}

fn plugin_surface(params: &Value) -> Option<Surface> {
    let id = params["pluginId"].as_str()?;
    let name = params["surface"].as_str()?;
    if !valid_runtime_id(id) || !valid_surface(name) {
        return None;
    }
    Some(Surface::Plugin {
        id: id.to_owned(),
        name: name.to_owned(),
    })
}
