use std::{
    cell::{Cell, RefCell},
    fmt,
    rc::Rc,
    sync::Arc,
    time::{Duration, Instant},
};

use ai_win_core::{
    bridge::{
        backlog::FrameBacklog,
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
use crate::{
    RelayState, RendererSource,
    virtual_socket::{MAX_ACCOUNTED_FRAME_BYTES, VirtualSocketPipe},
};

const FRAME_BACKLOG_LIMIT: usize = 16 * 1024 * 1024;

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
            backlog_alarm: Cell::new(false),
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
        self.bridge.pump();
        self.bridge.delivery.pump(&self.webview.web);
        Ok(())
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
    backlog_alarm: Cell<bool>,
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
                    if let Some(frame) = self.sockets.borrow_mut().handle(method, params) {
                        self.delivery.post_frame(frame);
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
        self.backlog_alarm.set(false);
        (self.callbacks.on_navigation)();
    }

    fn pump(&self) {
        for frame in self.sockets.borrow_mut().drain() {
            self.delivery.post_frame(frame);
        }
        let bytes = self.delivery.pending_frame_bytes();
        let overdue = self.backlog.borrow_mut().exceeded(bytes, Instant::now());
        if bytes > MAX_ACCOUNTED_FRAME_BYTES || overdue {
            self.backlog_alarm.set(false);
            self.delivery.drop_frames();
            for close in self
                .sockets
                .borrow_mut()
                .close_all(1013, "The renderer stream fell behind.")
            {
                self.delivery.post_frame(close);
            }
        } else if bytes > FRAME_BACKLOG_LIMIT && !self.backlog_alarm.replace(true) {
            let wake = Arc::clone(&self.callbacks.wake);
            self.relay.runtime.spawn(async move {
                tokio::time::sleep(Duration::from_secs(10)).await;
                wake();
            });
        } else if bytes <= FRAME_BACKLOG_LIMIT {
            self.backlog_alarm.set(false);
        }
    }
}

#[derive(Deserialize)]
struct CallId {
    #[serde(rename = "type")]
    kind: String,
    id: u64,
}
