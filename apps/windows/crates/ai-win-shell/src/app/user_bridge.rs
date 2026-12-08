use super::{app_loop::App, app_runtime::Revision};
use crate::win32::{Surface, Window};
use ai_win_core::bridge::coding::UserAppMessage;
use ai_win_relay::{Responder, UserAppCallbacks};
use serde_json::{Value, json};
use std::rc::Rc;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

pub fn callbacks(app: &Rc<App>, window: &Rc<Window>, id: String) -> UserAppCallbacks {
    let weak = Rc::downgrade(app);
    let target = Rc::downgrade(window);
    let internal_app = weak.clone();
    let internal_target = target.clone();
    let navigation_target = target.clone();
    let link_app = weak.clone();
    let link_target = target.clone();
    let link_id = id.clone();
    UserAppCallbacks {
        wake: app.wake.clone(),
        on_message: Rc::new(move |message, reply| {
            let (Some(app), Some(window)) = (weak.upgrade(), target.upgrade()) else {
                return;
            };
            let id = id.clone();
            let queued = app.deferred.submit(
                &app,
                &window,
                (message, reply),
                move |app, window, (message, reply)| {
                    user_message(app, window, &id, message, reply);
                },
            );
            if let Err((_, reply)) = queued {
                reply.error("The Windows shell is busy. Try again shortly.");
            }
        }),
        on_navigation: Rc::new(move || {
            if let Some(window) = navigation_target.upgrade() {
                window.navigated();
            }
        }),
        on_internal: Rc::new(move |kind, value| {
            let (Some(app), Some(window)) = (internal_app.upgrade(), internal_target.upgrade())
            else {
                return;
            };
            match kind {
                "dragRegions" => window.update_drag(&value),
                "colorScheme" => app.user_apps.send_theme(&app, &window.surface),
                "errorCapture" => record_diagnostic(&app, &window.surface, value),
                "keyboardIntent" => {
                    let _ = app.deferred.submit(&app, &window, (), |app, window, ()| {
                        app.windows.activate_clicked_editor(window);
                    });
                }
                _ => {}
            }
        }),
        on_external_link: Rc::new(move |url| {
            if let (Some(app), Some(window)) = (link_app.upgrade(), link_target.upgrade()) {
                let id = link_id.clone();
                let _ = app
                    .deferred
                    .submit(&app, &window, url, move |app, window, url| {
                        let _guard = window.lower_for_system_panel();
                        let _ = app.host.user_call(
                            window.hwnd.get(),
                            &id,
                            "link.open",
                            &json!({"url":url}),
                        );
                    });
            }
        }),
    }
}

fn user_message(
    app: &Rc<App>,
    window: &Window,
    id: &str,
    message: UserAppMessage,
    reply: Responder,
) {
    match message {
        UserAppMessage::Call { method, params } => {
            let _guard = window.lower_for_system_panel();
            match app.host.user_call(window.hwnd.get(), id, &method, &params) {
                Ok(value) => {
                    reply.result(value);
                }
                Err(error) => {
                    reply.error(&error);
                }
            }
        }
        UserAppMessage::Post { method, params } => match method.as_str() {
            "app.ready" => {
                window.mark_ready();
                app.user_apps.send_theme(app, &window.surface);
                app.user_apps.update_window_state(app, &window.surface);
                reply.result(Value::Null);
            }
            "window.dragRegions" => {
                window.update_drag(&params);
                reply.result(Value::Null);
            }
            "app.error" => {
                record_diagnostic(app, &window.surface, params);
                reply.result(Value::Null);
            }
            "surface.close" if matches!(window.surface, Surface::Plugin { .. }) => {
                reply.result(Value::Null);
                app.close(&window.surface);
            }
            _ => {
                reply.error("The app cannot use that operation.");
            }
        },
    }
}

fn record_diagnostic(app: &App, surface: &Surface, event: Value) {
    let Some(Revision::App(version)) = app.user_apps.revision(surface) else {
        return;
    };
    let (Some(kind), Some(message)) = (event["kind"].as_str(), event["message"].as_str()) else {
        return;
    };
    let kind = match kind {
        "error" | "console" | "unhandledrejection" => kind,
        "rejection" => "unhandledrejection",
        _ => return,
    };
    let Ok(at) = OffsetDateTime::now_utc().format(&Rfc3339) else {
        return;
    };
    let mut entry = json!({ "kind": kind, "message": message, "version": version, "at": at });
    if let Some(stack) = event["stack"].as_str() {
        entry["stack"] = json!(stack);
    }
    app.user_apps.submit_diagnostic(surface, entry);
}
