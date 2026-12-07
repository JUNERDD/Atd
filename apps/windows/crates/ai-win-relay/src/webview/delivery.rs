use std::{
    cell::{Cell, RefCell},
    fmt,
    rc::{Rc, Weak},
    sync,
    time::Instant,
};

use ai_win_core::bridge::{
    backlog::FrameBacklog,
    coding,
    outbox::{Action, BridgeOutbox, Scope},
};
use serde::Deserialize;
use serde_json::{Value, json};
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2;
use windows::core::{HSTRING, Result};

use super::Wake;
use crate::{renderer_calls::ReplyDocument, virtual_socket::VirtualSocketPipe};

pub(crate) struct Delivery {
    outbox: RefCell<BridgeOutbox>,
    document: RefCell<ReplyDocument>,
    serial: Cell<u64>,
    in_flight: Cell<Option<InFlight>>,
    wake: Wake,
}

#[derive(Clone, Copy)]
struct InFlight {
    serial: u64,
    generation: u64,
}

impl Delivery {
    pub fn new(wake: Wake) -> Self {
        Self {
            outbox: RefCell::default(),
            document: RefCell::default(),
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
        self.document.borrow_mut().unload();
        self.reset_outbox();
    }

    pub fn close(&self) {
        if self.document.borrow_mut().close() {
            self.reset_outbox();
        }
    }

    fn reset_outbox(&self) {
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

    pub fn post_socket_reply(
        &self,
        sockets: &mut VirtualSocketPipe,
        reply: Value,
    ) -> std::result::Result<(), &'static str> {
        let action = sockets.post_outbox_reply(&mut self.outbox.borrow_mut(), reply)?;
        self.schedule(action);
        Ok(())
    }

    pub fn pump_socket_frames(
        &self,
        sockets: &mut VirtualSocketPipe,
        backlog: &mut FrameBacklog,
    ) -> std::result::Result<(), &'static str> {
        sockets.pump_outbox(&mut self.outbox.borrow_mut(), backlog, Instant::now())
    }

    pub fn outstanding_frame_bytes(&self) -> usize {
        self.outbox.borrow().outstanding_frame_bytes()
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

    pub fn pump(&self, web: &ICoreWebView2) -> Result<()> {
        let Some(message) = self.outbox.borrow_mut().next_message() else {
            return Ok(());
        };
        let serial = self.serial.get() + 1;
        self.serial.set(serial);
        let generation = self.generation();
        self.in_flight.set(Some(InFlight { serial, generation }));
        let mut packet =
            json!({ "type": "__atdDelivery", "serial": serial, "generation": generation });
        packet["message"] = message;
        // SAFETY: Only the controller's owning STA can pump the delivery queue.
        unsafe { web.PostWebMessageAsJson(&HSTRING::from(packet.to_string())) }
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

    /// The delivery owns the only strong reference. Unload or teardown retires it immediately.
    pub fn document_lifetime(&self) -> sync::Weak<()> {
        self.target
            .upgrade()
            .filter(|target| self.generation == target.generation() && !self.finished.get())
            .map(|target| target.document.borrow().lifetime())
            .unwrap_or_default()
    }

    pub fn complete(self, result: std::result::Result<Value, String>) {
        match result {
            Ok(value) => self.result(value),
            Err(error) => self.error(&error),
        };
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
        if self.generation != target.generation()
            || !target.document.borrow().is_open()
            || self.finished.replace(true)
        {
            return false;
        }
        target.post(message, Scope::Document);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::renderer_calls::RendererCalls;
    use std::sync::Arc;

    fn responder(target: &Rc<Delivery>, id: u64) -> Responder {
        Responder::new(
            target,
            Some((id, "window.show".into(), ReplyKind::Renderer)),
        )
    }

    #[test]
    fn provider_results_use_the_original_schema_and_responder_once() {
        let target = Rc::new(Delivery::new(Arc::new(|| {})));
        target.ready();
        let reply = responder(&target, 17);
        assert!(reply.result(json!({"unexpected": true})));
        assert!(!reply.result(json!({})));
        let message = target.outbox.borrow_mut().next_message().unwrap();
        assert_eq!(message["type"], "error");
        assert_eq!(message["id"], 17);
        assert!(message["message"].is_string());
        let generation = target.generation();
        let mut outbox = target.outbox.borrow_mut();
        assert_eq!(outbox.completed(generation), Action::None);
        assert!(outbox.next_message().is_none());
    }

    #[test]
    fn replacing_or_closing_the_webview_revokes_outstanding_provider_work() {
        let target = Rc::new(Delivery::new(Arc::new(|| {})));
        target.ready();
        let mut calls = RendererCalls::new(Arc::new(|| {}));
        let original = responder(&target, 7);
        let late = calls.begin(original.document_lifetime(), original).unwrap();
        let already_drained = responder(&target, 8);
        target.unload();
        target.ready();
        assert!(!late.is_active());
        already_drained.complete(Ok(json!({})));
        late.complete(Ok(json!({})));
        assert!(calls.drain().is_empty());
        assert!(target.outbox.borrow_mut().next_message().is_none());

        let replacement = responder(&target, 7);
        calls
            .begin(replacement.document_lifetime(), replacement)
            .unwrap()
            .complete(Ok(json!({})));
        for (reply, result) in calls.drain() {
            reply.complete(result);
        }
        assert_eq!(
            target.outbox.borrow_mut().next_message(),
            Some(json!({"type":"result", "id":7, "value":{}}))
        );
        let live = responder(&target, 9);
        let work = calls.begin(live.document_lifetime(), live).unwrap();
        // A pump can keep its Rc for the rest of this turn, even after the HWND was removed.
        target.close();
        target.close();
        assert!(!work.is_active());
        target.unload();
        assert_eq!(responder(&target, 7).document_lifetime().strong_count(), 0);
        drop(target);
        drop(work);
        assert!(calls.drain().is_empty());
    }
}
