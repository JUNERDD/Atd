use std::{
    cell::{Cell, RefCell},
    fmt,
    rc::Rc,
    sync::Arc,
    time::Instant,
};

use ai_win_core::{
    bridge::{
        backlog::{FRAME_BACKLOG_LIMIT, FrameBacklog},
        coding::{self, RendererMessage},
        outbox::Scope,
    },
    relay::path::{NormalizedPath, RENDERER_ORIGIN, RawUrl},
};
use serde::Deserialize;
use serde_json::Value;
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use windows::{
    Win32::Foundation::E_INVALIDARG,
    core::{Error, Result},
};

use super::{
    Responder, Wake, WebView,
    delivery::{Delivery, ReplyKind},
    request_forward::Page,
};
use crate::{RelayState, RendererSource, virtual_socket::VirtualSocketPipe};

#[derive(Clone)]
pub struct RendererCallbacks {
    pub on_message: Rc<dyn Fn(RendererMessage, Responder)>,
    pub wake: Wake,
    pub entry_url: String,
    pub on_navigation: Rc<dyn Fn()>,
    pub on_keyboard_intent: Rc<dyn Fn()>,
}

impl fmt::Debug for RendererCallbacks {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RendererCallbacks").finish_non_exhaustive()
    }
}

pub struct RendererSession {
    webview: Rc<WebView>,
    bridge: Rc<RendererBridge>,
}

impl fmt::Debug for RendererSession {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RendererSession").finish_non_exhaustive()
    }
}

impl RendererSession {
    pub fn attach(
        environment: &ICoreWebView2Environment,
        controller: &ICoreWebView2Controller,
        relay: Arc<RelayState>,
        source: RendererSource,
        callbacks: RendererCallbacks,
    ) -> Result<Self> {
        let entry = RawUrl::parse(&callbacks.entry_url, RENDERER_ORIGIN)
            .ok()
            .and_then(|url| {
                NormalizedPath::parse(url.path)
                    .ok()
                    .filter(|path| !path.is_api())
            });
        if entry.is_none() {
            return Err(Error::from(E_INVALIDARG));
        }
        let webview = WebView::configure(
            environment,
            controller,
            Arc::clone(&relay),
            Arc::clone(&callbacks.wake),
        )?;
        let bridge = Rc::new(RendererBridge {
            delivery: Rc::new(Delivery::new(Arc::clone(&callbacks.wake))),
            sockets: RefCell::new(VirtualSocketPipe::new(
                Arc::clone(&relay),
                Arc::clone(&callbacks.wake),
            )),
            backlog: RefCell::default(),
            backlog_alarm: Cell::new(None),
            terminal_error: Cell::new(None),
            relay,
            callbacks,
        });
        let weak = Rc::downgrade(&bridge);
        let resource_owner = Rc::downgrade(&webview.resources);
        let reset = Rc::new(move || {
            if let Some(resources) = resource_owner.upgrade() {
                resources.abort_pending();
            }
            if let Some(bridge) = weak.upgrade() {
                bridge.unload();
            }
        });
        let weak = Rc::downgrade(&bridge);
        webview.attach(
            Page::Renderer(source),
            reset,
            None,
            Rc::new(move |json| {
                if let Some(bridge) = weak.upgrade() {
                    bridge.receive(json);
                }
            }),
        )?;
        webview.navigate_after_script(
            include_str!("renderer.js"),
            bridge.callbacks.entry_url.clone(),
        )?;
        Ok(Self { webview, bridge })
    }

    pub fn pump(&self) -> std::result::Result<(), String> {
        self.webview.pump_resources()?;
        self.bridge.pump()?;
        self.bridge
            .delivery
            .pump(&self.webview.web)
            .map_err(|error| format!("Could not deliver to the renderer: {error}"))
    }

    /// Ends replies immediately when the shell removes this session, including during a pump.
    pub fn close_replies(&self) {
        self.bridge.delivery.close();
    }

    pub fn event(&self, envelope: Value) -> bool {
        if !valid_event(&envelope) {
            return false;
        }
        self.bridge.delivery.post(envelope, Scope::App);
        true
    }

    /// A gesture or reply addressed to the currently-ready page expires on navigation.
    pub fn document_event(&self, envelope: Value) -> bool {
        valid_event(&envelope) && self.bridge.delivery.post_to_current_document(envelope)
    }

    pub fn state(&self, envelope: Value) -> bool {
        if !valid_event(&envelope) {
            return false;
        }
        self.bridge.delivery.state(envelope);
        true
    }
}

fn valid_event(value: &Value) -> bool {
    value.get("type").and_then(Value::as_str) == Some("event")
        && value
            .get("event")
            .and_then(Value::as_str)
            .is_some_and(|name| {
                coding::event(name, value["payload"].clone()).is_ok_and(|checked| checked == *value)
            })
}

struct RendererBridge {
    delivery: Rc<Delivery>,
    sockets: RefCell<VirtualSocketPipe>,
    backlog: RefCell<FrameBacklog>,
    backlog_alarm: Cell<Option<Instant>>,
    terminal_error: Cell<Option<&'static str>>,
    relay: Arc<RelayState>,
    callbacks: RendererCallbacks,
}

impl RendererBridge {
    fn receive(&self, json: &str) {
        if json == r#"{"type":"__atdNativeFocusIntent"}"# {
            (self.callbacks.on_keyboard_intent)();
            return;
        }
        if self.delivery.handle_ack(json) {
            if self.delivery.outstanding_frame_bytes() <= FRAME_BACKLOG_LIMIT {
                *self.backlog.borrow_mut() = FrameBacklog::default();
            }
            return;
        }
        let message = match RendererMessage::decode(json) {
            Ok(message) => message,
            Err(error) => {
                if let Ok(id) = serde_json::from_str::<CallId>(json)
                    && id.kind == "call"
                    && (1..=9_007_199_254_740_991).contains(&id.id)
                {
                    self.delivery
                        .post(coding::error(id.id, &error.to_string()), Scope::Document);
                }
                return;
            }
        };
        let request = match &message {
            RendererMessage::Call { id, method, .. } => {
                Some((*id, method.clone(), ReplyKind::Renderer))
            }
            RendererMessage::Post { method, params } => {
                if method == "bridge.ready" {
                    self.delivery.ready();
                }
                if matches!(
                    method.as_str(),
                    "socket.open" | "socket.send" | "socket.close"
                ) {
                    let mut sockets = self.sockets.borrow_mut();
                    if let Some(frame) = sockets.handle(method, params)
                        && let Err(error) = self.delivery.post_socket_reply(&mut sockets, frame)
                    {
                        self.terminal_error.set(Some(error));
                        (self.callbacks.wake)();
                    }
                    return;
                }
                None
            }
        };
        (self.callbacks.on_message)(message, Responder::new(&self.delivery, request));
    }

    fn unload(&self) {
        self.delivery.unload();
        self.sockets
            .borrow_mut()
            .close_all(1001, "The page went away.");
        *self.backlog.borrow_mut() = FrameBacklog::default();
        self.backlog_alarm.set(None);
        self.terminal_error.set(None);
        (self.callbacks.on_navigation)();
    }

    fn pump(&self) -> std::result::Result<(), String> {
        if let Some(error) = self.terminal_error.take() {
            return Err(error.into());
        }
        let mut backlog = self.backlog.borrow_mut();
        self.delivery
            .pump_socket_frames(&mut self.sockets.borrow_mut(), &mut backlog)?;
        let alarm = backlog.deadline();
        if self.backlog_alarm.replace(alarm) != alarm
            && let Some(deadline) = alarm
        {
            let wake = Arc::clone(&self.callbacks.wake);
            self.relay.runtime.spawn(async move {
                tokio::time::sleep_until(deadline.into()).await;
                wake();
            });
        }
        Ok(())
    }
}

#[derive(Deserialize)]
struct CallId {
    #[serde(rename = "type")]
    kind: String,
    id: u64,
}
