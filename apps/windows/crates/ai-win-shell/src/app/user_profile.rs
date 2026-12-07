use super::{
    app_loop::App,
    surface_calls::{close_controller, finish},
};
use crate::win32::{Surface, windows::WindowSpec};
use ai_win_relay::{Responder, environment};
use std::rc::Rc;
use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2_13, ICoreWebView2Controller};
use windows::core::Interface;

pub fn clear_profile(app: &Rc<App>, id: String, reply: Responder) {
    let surface = Surface::UserAppProfile(id.clone());
    if app.windows.get(&surface).is_some() {
        reply.error("This app's data is already being cleared.");
        return;
    }
    app.close(&Surface::UserApp(id.clone()));
    let spec = WindowSpec {
        surface: surface.clone(),
        title: "Atd",
        size: None,
        minimum: None,
        presentation: Default::default(),
    };
    let window = match app.make_window(spec) {
        Ok(window) => window,
        Err(error) => {
            reply.error(&error);
            return;
        }
    };
    let response = Rc::new(std::cell::RefCell::new(Some(reply)));
    let finished = response.clone();
    let weak = Rc::downgrade(app);
    let start = environment::create_user_app_environment(&app.data, &id.clone(), move |env| {
        let Some(app) = weak.upgrade() else { return };
        let cleanup = window.surface.clone();
        let result = env.and_then(|env| {
            let weak = Rc::downgrade(&app);
            let finished = finished.clone();
            let surface = cleanup.clone();
            environment::create_user_app_controller(
                &env.clone(),
                window.hwnd.get(),
                &id,
                move |controller| {
                    let result = controller.and_then(|(_, controller)| {
                        let result = delete_profile(&controller);
                        close_controller(&controller);
                        result
                    });
                    if let Some(app) = weak.upgrade() {
                        app.close(&surface);
                    }
                    finish(&finished, result.map_err(|error| error.to_string()));
                },
            )
        });
        if let Err(error) = result {
            app.close(&cleanup);
            finish(&finished, Err(error.to_string()));
        }
    });
    if let Err(error) = start {
        app.close(&surface);
        finish(&response, Err(error.to_string()));
    }
}

fn delete_profile(controller: &ICoreWebView2Controller) -> windows::core::Result<()> {
    // SAFETY: Called only with a live controller on the creating STA.
    let profile = unsafe {
        controller
            .CoreWebView2()?
            .cast::<ICoreWebView2_13>()?
            .Profile()?
    };
    environment::delete_user_app_profile(&profile)
}
