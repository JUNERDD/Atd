use std::{
    cell::{Cell, RefCell},
    fmt,
    rc::{Rc, Weak},
};

use ai_win_core::bridge::{
    coding,
    outbox::{Action, BridgeOutbox, Scope},
};
use serde::Deserialize;
use serde_json::{Value, json};
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2;
use windows::core::HSTRING;

use super::Wake;

pub(crate) struct Delivery {
    outbox: RefCell<BridgeOutbox>,
    serial: Cell<u64>,
    in_flight: Cell<Option<InFlight>>,
    wake: Wake,
}

#[derive(Clone, Copy)]
struct InFlight {
    serial: u64,
    generation: u64,
    socket_bytes: usize,
}

impl Delivery {
    pub fn new(wake: Wake) -> Self {
        Self {
            outbox: RefCell::default(),
            serial: Cell::new(0),
            in_flight: Cell::new(None),
            wake,
        }
    }

    pub fn generation(&self) -> u64 {
        self.outbox.borrow().generation()
    }

    pub fn ready(&self) {
        let action = self.outbox.borrow_mut().page_did_become_ready();
        self.schedule(action);
    }

    pub fn unload(&self) {
        self.in_flight.set(None);
        self.outbox.borrow_mut().page_did_unload();
    }

    pub fn post(&self, message: Value, scope: Scope) {
        let action = self.outbox.borrow_mut().post(message, scope);
        self.schedule(action);
    }

    pub fn post_to_current_document(&self, message: Value) -> bool {
        let mut outbox = self.outbox.borrow_mut();
        if !outbox.page_ready() {
            return false;
        }
        let action = outbox.post(message, Scope::Document);
        drop(outbox);
        self.schedule(action);
        true
    }

    pub fn state(&self, message: Value) {
        let action = self.outbox.borrow_mut().set_state(message);
        self.schedule(action);
    }

    pub fn post_frame(&self, message: Value) {
        let action = self.outbox.borrow_mut().post_frame(message);
        self.schedule(action);
    }

    pub fn drop_frames(&self) {
        self.outbox.borrow_mut().drop_pending_frames();
    }

    pub fn pending_frame_bytes(&self) -> usize {
        self.outbox.borrow().pending_frame_bytes()
            + self.in_flight.get().map_or(0, |flight| flight.socket_bytes)
    }

    pub fn handle_ack(&self, value: &str) -> bool {
        if value.trim_start().starts_with('{')
            && let Ok(ack) = serde_json::from_str::<Ack>(value)
        {
            self.acknowledge(ack.serial, ack.generation);
            return true;
        }
        false
    }

    fn acknowledge(&self, serial: u64, generation: u64) {
        if self
            .in_flight
            .get()
            .is_some_and(|request| request.serial == serial && request.generation == generation)
        {
            self.in_flight.set(None);
            let action = self.outbox.borrow_mut().completed(generation);
            self.schedule(action);
        }
    }

    pub fn pump(&self, web: &ICoreWebView2) {
        let Some(message) = self.outbox.borrow_mut().next_message() else {
            return;
        };
        let socket_bytes = if message.get("event").and_then(Value::as_str) == Some("socket.frames")
        {
            message["payload"]["frames"].as_array().map_or(0, |frames| {
                frames
                    .iter()
                    .map(|frame| {
                        48 + ["socketId", "data", "reason"]
                            .iter()
                            .filter_map(|key| frame[key].as_str().map(str::len))
                            .sum::<usize>()
                    })
                    .sum()
            })
        } else {
            0
        };
        let serial = self.serial.get() + 1;
        self.serial.set(serial);
        let generation = self.generation();
        self.in_flight.set(Some(InFlight {
            serial,
            generation,
            socket_bytes,
        }));
        let packet = json!({ "type": "__atdDelivery", "serial": serial, "generation": generation, "message": message });
        // SAFETY: Only the controller's owning STA can pump the delivery queue.
        if unsafe { web.PostWebMessageAsJson(&HSTRING::from(packet.to_string())) }.is_err() {
            self.acknowledge(serial, generation);
        }
    }

    fn schedule(&self, action: Action) {
        if action == Action::Flush {
            (self.wake)();
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Ack {
    #[serde(rename = "type")]
    _kind: AckKind,
    serial: u64,
    generation: u64,
}

#[derive(Deserialize)]
enum AckKind {
    #[serde(rename = "__atdAck")]
    Delivery,
}

#[derive(Debug, Clone, Copy)]
pub(crate) enum ReplyKind {
    Renderer,
    UserApp,
}

/// A one-shot reply tied to the originating page and generated method schema.
pub struct Responder {
    target: Weak<Delivery>,
    generation: u64,
    request: Option<(u64, String, ReplyKind)>,
    finished: Cell<bool>,
}

impl fmt::Debug for Responder {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Responder")
            .field("generation", &self.generation)
            .field("request", &self.request)
            .field("finished", &self.finished.get())
            .finish()
    }
}

impl Responder {
    pub(crate) fn new(target: &Rc<Delivery>, request: Option<(u64, String, ReplyKind)>) -> Self {
        Self {
            generation: target.generation(),
            target: Rc::downgrade(target),
            request,
            finished: Cell::new(false),
        }
    }

    pub fn result(&self, value: Value) -> bool {
        let Some((id, method, kind)) = &self.request else {
            return false;
        };
        let result = match kind {
            ReplyKind::Renderer => coding::result(*id, method, value),
            ReplyKind::UserApp => coding::user_app_result(method, &value)
                .map(|()| json!({ "type": "__atdAppReply", "__atdReplyId": id, "value": value })),
        };
        match result {
            Ok(message) => self.send(message),
            Err(error) => self.error(&error.to_string()),
        }
    }

    pub fn error(&self, message: &str) -> bool {
        let Some((id, _, kind)) = &self.request else {
            return false;
        };
        let response = match kind {
            ReplyKind::Renderer => coding::error(*id, message),
            ReplyKind::UserApp => json!({
                "type": "__atdAppReply", "__atdReplyId": id,
                "error": message.chars().take(2000).collect::<String>(),
            }),
        };
        self.send(response)
    }

    fn send(&self, message: Value) -> bool {
        let Some(target) = self.target.upgrade() else {
            return false;
        };
        if self.generation != target.generation() || self.finished.replace(true) {
            return false;
        }
        target.post(message, Scope::Document);
        true
    }
}
