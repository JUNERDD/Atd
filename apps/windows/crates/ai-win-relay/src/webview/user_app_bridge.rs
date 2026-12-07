use std::{fmt, rc::Rc, sync::Arc};

use ai_win_core::bridge::coding::UserAppMessage;
use serde::Deserialize;
use serde_json::{Value, json, value::RawValue};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use windows::{
    Win32::Foundation::E_FAIL,
    core::{Error, Interface, Result},
};

use super::{
    Responder, Wake, WebView,
    delivery::{Delivery, ReplyKind},
    navigation_lock::ExternalLink,
    request_forward::Page,
};
use crate::{RelayState, UserAppContent};

pub type UserAppInternal = Rc<dyn Fn(&str, Value)>;

#[derive(Clone)]
pub struct UserAppCallbacks {
    pub on_message: Rc<dyn Fn(UserAppMessage, Responder)>,
    pub on_internal: UserAppInternal,
    pub on_external_link: ExternalLink,
    pub on_navigation: Rc<dyn Fn()>,
    pub wake: Wake,
}

impl fmt::Debug for UserAppCallbacks {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("UserAppCallbacks").finish_non_exhaustive()
    }
}

pub struct UserAppSession {
    webview: Rc<WebView>,
    delivery: Rc<Delivery>,
}

impl fmt::Debug for UserAppSession {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("UserAppSession").finish_non_exhaustive()
    }
}

impl UserAppSession {
    pub fn attach(
        environment: &ICoreWebView2Environment,
        controller: &ICoreWebView2Controller,
        state: Arc<RelayState>,
        content: UserAppContent,
        callbacks: UserAppCallbacks,
    ) -> Result<Self> {
        let webview =
            WebView::configure(environment, controller, state, Arc::clone(&callbacks.wake))?;
        let delivery = Rc::new(Delivery::new(Arc::clone(&callbacks.wake)));
        let weak = Rc::downgrade(&delivery);
        let resource_owner = Rc::downgrade(&webview.resources);
        let internal = Rc::clone(&callbacks.on_internal);
        let navigation = Rc::clone(&callbacks.on_navigation);
        let reset = Rc::new(move || {
            if let Some(resources) = resource_owner.upgrade() {
                resources.abort_pending();
            }
            if let Some(delivery) = weak.upgrade() {
                delivery.unload();
            }
            navigation();
            internal("dragRegions", json!({ "rects": [] }));
        });
        let origin = serde_json::to_string(content.origin()).unwrap_or_default();
        let script = format!(
            "(() => {{\n{}\n{}\nbootUserApp({origin}, atdUserAppDragRegions);\n}})();",
            document_script(include_str!("user_app.js"))?,
            document_script(include_str!("drag_regions.js"))?
        );
        let uri = content.entry_url();
        let weak = Rc::downgrade(&delivery);
        let external = Rc::clone(&callbacks.on_external_link);
        webview.attach(
            Page::UserApp(content),
            reset,
            Some(external),
            Rc::new(move |json| {
                if let Some(delivery) = weak.upgrade() {
                    receive(&delivery, &callbacks, json);
                }
            }),
        )?;
        webview.health.borrow_mut().track_opening();
        webview.navigate_after_script(&script, uri)?;
        Ok(Self { webview, delivery })
    }

    pub fn profile(&self) -> Result<ICoreWebView2Profile> {
        let web: ICoreWebView2_13 = self.webview.web.cast()?;
        // SAFETY: The user-app controller and profile are owned by the current WebView2 STA.
        unsafe { web.Profile() }
    }

    /// Settles the first admitted, top-level document independently of the app SDK.
    pub fn take_open_result(&self) -> Option<std::result::Result<(), String>> {
        self.webview.health.borrow_mut().take_open_result()
    }

    pub fn pump(&self) -> std::result::Result<(), String> {
        let result = self.webview.pump_resources().and_then(|()| {
            self.delivery
                .pump(&self.webview.web)
                .map_err(|error| format!("Could not deliver to the user app: {error}"))
        });
        if let Err(error) = result {
            if self.webview.health.borrow_mut().fail_opening(&error) {
                (self.webview.wake)();
                return Ok(());
            }
            return Err(error);
        }
        Ok(())
    }

    pub fn theme(&self, theme: Value) -> bool {
        if !theme.is_object() {
            return false;
        }
        self.delivery
            .state(json!({ "type": "event", "event": "atdApp.theme", "payload": theme }));
        true
    }

    pub fn window_state(&self, state: Value) -> bool {
        if !state.is_object() {
            return false;
        }
        self.delivery
            .state(json!({ "type": "event", "event": "atdApp.windowState", "payload": state }));
        true
    }
}

fn document_script(module: &str) -> Result<&str> {
    module
        .strip_prefix("export default ")
        .ok_or_else(|| Error::from(E_FAIL))
}

fn receive(delivery: &Rc<Delivery>, callbacks: &UserAppCallbacks, json: &str) {
    if !json.trim_start().starts_with('{') || delivery.handle_ack(json) {
        return;
    }
    match serde_json::from_str::<AppEnvelope<'_>>(json) {
        Ok(AppEnvelope::Request { reply_id, message }) => {
            let Ok(decoded) = UserAppMessage::decode(message.get()) else {
                if let Some(id) = reply_id.filter(|id| valid_reply_id(*id)) {
                    Responder::new(delivery, Some((id, String::new(), ReplyKind::UserApp)))
                        .error("Invalid app bridge message.");
                }
                return;
            };
            let request = match (&decoded, reply_id) {
                (UserAppMessage::Call { method, .. }, Some(id)) if valid_reply_id(id) => {
                    Some((id, method.clone(), ReplyKind::UserApp))
                }
                (UserAppMessage::Post { .. }, None) => None,
                _ => return,
            };
            (callbacks.on_message)(decoded, Responder::new(delivery, request));
        }
        Ok(AppEnvelope::Internal { event, payload }) => {
            if event == "ready" && payload.is_null() {
                delivery.ready();
            } else if valid_internal(&event, &payload) {
                (callbacks.on_internal)(&event, payload);
            }
        }
        Err(_) => {}
    }
}

fn valid_reply_id(id: u64) -> bool {
    (1..=9_007_199_254_740_991).contains(&id)
}

fn valid_internal(event: &str, payload: &Value) -> bool {
    match event {
        "colorScheme" => matches!(payload.as_str(), Some("light" | "dark")),
        "errorCapture" => payload.as_object().is_some_and(|error| {
            error.len() <= 4
                && matches!(
                    error.get("kind").and_then(Value::as_str),
                    Some("error" | "rejection")
                )
                && error
                    .get("message")
                    .and_then(Value::as_str)
                    .is_some_and(|msg| msg.chars().count() <= 1024)
                && error.get("filename").is_none_or(|value| {
                    value
                        .as_str()
                        .is_some_and(|path| path.chars().count() <= 1024)
                })
                && error
                    .get("line")
                    .is_none_or(|value| value.as_u64().is_some())
        }),
        "dragRegions" => {
            let wire = json!({ "type": "post", "method": "window.dragRegions", "params": payload });
            UserAppMessage::decode(&wire.to_string()).is_ok()
        }
        _ => false,
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", deny_unknown_fields)]
enum AppEnvelope<'a> {
    #[serde(rename = "__atdAppRequest")]
    Request {
        #[serde(rename = "__atdReplyId")]
        reply_id: Option<u64>,
        #[serde(borrow)]
        message: &'a RawValue,
    },
    #[serde(rename = "__atdAppInternal")]
    Internal { event: String, payload: Value },
}
