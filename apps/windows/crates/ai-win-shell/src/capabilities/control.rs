use super::cancellation::{Calls, Invocation, Watch};
use super::shell_modules::ServiceConnectionChange;
use super::{DeviceResource, Host, actions, client::string, clipboard, file_dialogs};
use ai_win_core::bridge::generated::shell_modules::ShellCallFrame;
use ai_win_relay::{
    control_inbox::{ComputerEvent, ComputerInbox},
    control_stream::{ControlEvent, ControlReply},
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use windows::Win32::Foundation::HWND;

#[cfg(test)]
mod lifecycle_tests;

const FRAME_CAPACITY: usize = 64;

type Frame = (Value, ControlReply);

#[derive(Default)]
struct FrameQueue {
    generation: Option<u64>,
    ordinary: usize,
    pending: Vec<Frame>,
}

impl FrameQueue {
    fn reset(&mut self, generation: Option<u64>) -> Vec<Frame> {
        self.generation = generation;
        self.take()
    }

    fn take(&mut self) -> Vec<Frame> {
        self.ordinary = 0;
        std::mem::take(&mut self.pending)
    }

    fn push(&mut self, frame: Frame) -> Result<Option<Frame>, Frame> {
        let (value, reply) = &frame;
        if self.generation != Some(reply.generation()) || !reply.is_connected() {
            return Err(frame);
        }
        let kind = value["type"].as_str();
        let replaced = if matches!(kind, Some("status" | "task.activity")) {
            // Each is a full snapshot. Keep its latest arrival in order with the surviving frames.
            self.pending
                .iter()
                .position(|(queued, _)| queued["type"].as_str() == kind)
                .map(|index| self.pending.remove(index))
        } else {
            if self.ordinary == FRAME_CAPACITY {
                return Err(frame);
            }
            self.ordinary += 1;
            None
        };
        self.pending.push(frame);
        Ok(replaced)
    }
}

pub(super) struct Inbox {
    priority: ComputerInbox,
    frames: Arc<Mutex<FrameQueue>>,
}

impl Inbox {
    pub(super) fn new(
        tracker: Calls,
        has_computer: bool,
        wake: Arc<dyn Fn() + Send + Sync>,
    ) -> (Self, impl Fn(ControlEvent) + Send + Sync + 'static) {
        let frames = Arc::new(Mutex::new(FrameQueue::default()));
        let queued = frames.clone();
        let priority = ComputerInbox::default();
        let incoming = priority.clone();
        let receive = move |event| {
            if !incoming.observe(&event, has_computer) && tracker.observe(&event) {
                match event {
                    ControlEvent::Connected(reply) => {
                        let mut queue = queued.lock().expect("control frame queue");
                        let obsolete =
                            queue.reset(reply.is_connected().then_some(reply.generation()));
                        drop(queue);
                        drop(obsolete);
                    }
                    ControlEvent::Disconnected { generation } => {
                        let mut queue = queued.lock().expect("control frame queue");
                        if queue.generation == Some(generation) {
                            let obsolete = queue.reset(None);
                            drop(queue);
                            drop(obsolete);
                        }
                    }
                    ControlEvent::Frame { frame, reply } => {
                        let result = queued
                            .lock()
                            .expect("control frame queue")
                            .push((frame, reply));
                        if let Err((frame, reply)) = result {
                            if let Some(id) = frame["call"]["id"].as_str() {
                                tracker.finish(reply.generation(), id);
                            }
                            busy(&frame, &reply);
                        }
                    }
                    _ => {}
                }
            }
            wake();
        };
        (Self { priority, frames }, receive)
    }

    pub(super) fn drain(
        &self,
        mut priority: impl FnMut(ComputerEvent),
        mut frame: impl FnMut(&Value, &ControlReply),
    ) {
        self.priority.drain().into_iter().for_each(&mut priority);
        let frames = self.frames.lock().expect("control frame queue").take();
        for (value, reply) in &frames {
            // A frame may have arrived since the first priority drain. The transport always
            // observes its connection before enqueueing the frame, so drain again before use.
            self.priority.drain().into_iter().for_each(&mut priority);
            if reply.is_connected() {
                frame(value, reply);
            }
        }
    }

    pub(super) fn close(&self) {
        self.priority.close();
    }

    pub(super) fn drain_closed(&self, priority: impl FnMut(ComputerEvent)) {
        let obsolete = self.frames.lock().expect("control frame queue").reset(None);
        drop(obsolete);
        self.priority.drain().into_iter().for_each(priority);
    }
}

pub(super) fn busy(frame: &Value, reply: &ControlReply) {
    if let Some(response) = ai_win_relay::busy_response(frame) {
        reply.send(response);
    }
}

impl Host {
    pub(super) fn drain_control(
        &self,
        owner: HWND,
        visible: bool,
        present: impl Fn(&Value) -> bool,
    ) {
        self.inbox.drain(
            |event| self.deliver_priority_control(event),
            |frame, reply| self.control_frame(owner, visible, frame, reply, &present),
        );
    }

    pub(super) fn deliver_priority_control(&self, event: ComputerEvent) {
        use ServiceConnectionChange::{Connected, Disconnected};
        let (change, reason, anomaly) = match event {
            ComputerEvent::Connected { generation } => {
                (Connected(generation), "control.connected", false)
            }
            ComputerEvent::Disconnected { generation } => {
                (Disconnected(generation), "control.disconnected", true)
            }
            ComputerEvent::Request(request) => {
                if let Some(request) = request.reject_if_cancelled() {
                    self.modules.computer(ComputerEvent::Request(request));
                }
                return;
            }
            ComputerEvent::Cancelled { .. } => {
                self.modules.computer(event);
                return;
            }
        };
        self.ring.borrow_mut().record(reason, anomaly);
        self.modules.computer(event);
        self.modules.service_connection(change);
    }

    fn control_frame(
        &self,
        owner: HWND,
        visible: bool,
        frame: &Value,
        reply: &ControlReply,
        present: &impl Fn(&Value) -> bool,
    ) {
        match frame["type"].as_str() {
            Some("capability.call") => {
                let id = frame["call"]["id"].as_str().unwrap_or("");
                if let Some(invocation) = self.calls.invocation(reply, id) {
                    if invocation.is_active() {
                        if let Some(_watch) = Watch::start(owner, &invocation) {
                            self.serve(owner, visible, frame, reply, &invocation);
                        } else {
                            busy(frame, reply);
                        }
                    }
                    self.calls.finish(invocation.generation(), id);
                }
            }
            Some("shell.present") => {
                let request = &frame["request"];
                let result = if matches!(
                    request["kind"].as_str(),
                    Some("mcpServer" | "pluginTrust")
                ) {
                    let _lowered = crate::win32::windows::lower_system_panel(owner);
                    self.approval(owner, request, || reply.is_connected())
                        .unwrap_or_else(|_| json!({"approved":false,"reason":"unavailable"}))
                } else {
                    json!({"shown":matches!(request["kind"].as_str(),Some("plugin"|"pluginReview")) && present(request)})
                };
                reply.send(json!({"type":"shell.presented","id":frame["id"],"result":result}));
            }
            _ => self.modules.control(frame, reply),
        }
    }

    fn serve(
        &self,
        owner: HWND,
        visible: bool,
        frame: &Value,
        reply: &ControlReply,
        invocation: &Invocation,
    ) {
        if serde_json::from_value::<ShellCallFrame>(frame.clone()).is_err() {
            return;
        }
        let call = &frame["call"];
        let consumer = &call["consumer"];
        let op = call["op"].as_str().unwrap_or_default();
        let task_hidden =
            !visible && ai_win_core::capabilities::registry::needs_visible_panel(consumer, op);
        let _lowered = matches!(
            op,
            "files.pick" | "files.save" | "files.import" | "links.open"
        )
        .then(|| crate::win32::windows::lower_system_panel(owner));
        let result = if task_hidden {
            Err("The task panel is hidden".into())
        } else {
            self.operation(owner, op, &call["input"], consumer, invocation)
        };
        // Cancellation ends this request ID, even if a dialog or read completed concurrently.
        if !invocation.is_active() {
            return;
        }
        let response = match result {
            Ok(value) => json!({"ok":true,"value":value}),
            Err(message) => {
                let code = if task_hidden {
                    "capability_denied"
                } else if message == "Device is busy" {
                    "busy"
                } else {
                    "failed"
                };
                json!({"ok":false,"error":{"code":code,"message":message}})
            }
        };
        let mut response = response;
        response["type"] = json!("capability.reply");
        response["id"] = call["id"].clone();
        reply.send(response);
    }

    fn operation(
        &self,
        owner: HWND,
        op: &str,
        input: &Value,
        consumer: &Value,
        invocation: &Invocation,
    ) -> Result<Value, String> {
        match op {
            "clipboard.read" => {
                let _lease = self.claim(DeviceResource::Clipboard)?;
                let text = clipboard::read(owner)?;
                if text.is_empty() {
                    return Err("Clipboard contains no text".into());
                }
                Ok(json!({"text":text}))
            }
            "clipboard.write" => self.call(owner, false, op, input),
            "files.pick" | "files.import" => {
                let _lease = self.claim(DeviceResource::Dialog)?;
                let paths =
                    file_dialogs::pick(owner, &input["types"], input["multiple"] == true, false)?;
                let active = || invocation.is_active();
                ai_win_core::capabilities::files::use_selection(&paths, active, |paths| {
                    if op == "files.import" {
                        self.api.imported(paths, true)
                    } else {
                        actions::read_selected(paths, false, active)
                    }
                })
            }
            "files.save" => {
                let _lease = self.claim(DeviceResource::Dialog)?;
                actions::save(owner, input, false)
            }
            "links.open" => {
                let _lease = self.claim(DeviceResource::Dialog)?;
                let label = consumer["pluginId"]
                    .as_str()
                    .or(consumer["taskId"].as_str())
                    .or(consumer["kind"].as_str())
                    .ok_or("Unknown caller")?;
                actions::link(owner, string(input, "url")?, Some(label))
            }
            _ => self
                .modules
                .operation(owner, op, input, consumer, invocation),
        }
    }
}
