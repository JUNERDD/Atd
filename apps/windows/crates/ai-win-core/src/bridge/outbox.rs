use std::collections::{HashSet, VecDeque};

use serde_json::{Value, json};

#[must_use]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    None,
    Flush,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    /// Delivered to the next ready page if the current one unloads before acknowledging.
    App,
    /// Belongs to the current page and its call-id/socket namespace.
    Document,
}

#[derive(Debug)]
enum Entry {
    Message(Value, Scope),
    Frame(Value, usize),
}

#[derive(Debug)]
enum InFlight {
    State,
    App(Value),
    Document,
}

/// Per-webview queue. Its owner posts a single flush for the next UI turn, delivers one message,
/// then completes it with the captured generation once the document acknowledges it.
#[derive(Debug)]
pub struct BridgeOutbox {
    frame_batch_bytes: usize,
    frame_bytes: usize,
    states: Vec<(String, Value)>,
    dirty: HashSet<String>,
    queue: VecDeque<Entry>,
    in_flight: Option<InFlight>,
    generation: u64,
    page_ready: bool,
    flush_pending: bool,
}

impl Default for BridgeOutbox {
    fn default() -> Self {
        Self::new(4 * 1024 * 1024)
    }
}

impl BridgeOutbox {
    pub fn new(frame_batch_bytes: usize) -> Self {
        Self {
            frame_batch_bytes: frame_batch_bytes.max(1),
            frame_bytes: 0,
            states: Vec::new(),
            dirty: HashSet::new(),
            queue: VecDeque::new(),
            in_flight: None,
            generation: 0,
            page_ready: false,
            flush_pending: false,
        }
    }

    pub fn generation(&self) -> u64 {
        self.generation
    }

    pub fn is_in_flight(&self) -> bool {
        self.in_flight.is_some()
    }

    pub fn page_ready(&self) -> bool {
        self.page_ready
    }

    pub fn pending_frame_bytes(&self) -> usize {
        self.frame_bytes
    }

    /// Takes an event from `coding::event`, which has already checked its payload.
    pub fn set_state(&mut self, event: Value) -> Action {
        let Some(key) = state_key(&event) else {
            return Action::None;
        };
        if let Some((_, old)) = self.states.iter_mut().find(|(name, _)| name == &key) {
            if *old == event {
                return Action::None;
            }
            *old = event;
        } else {
            self.states.push((key.clone(), event));
        }
        self.dirty.insert(key);
        self.schedule()
    }

    pub fn post(&mut self, message: Value, scope: Scope) -> Action {
        self.queue.push_back(Entry::Message(message, scope));
        self.schedule()
    }

    /// A frame made by the virtual socket, in the generated `SocketFrame` wire shape.
    pub fn post_frame(&mut self, frame: Value) -> Action {
        let bytes = 48
            + ["socketId", "data", "reason"]
                .iter()
                .filter_map(|key| frame[*key].as_str())
                .map(str::len)
                .sum::<usize>();
        self.queue.push_back(Entry::Frame(frame, bytes));
        self.frame_bytes += bytes;
        self.schedule()
    }

    pub fn page_did_become_ready(&mut self) -> Action {
        if !self.page_ready {
            self.page_ready = true;
            self.dirty
                .extend(self.states.iter().map(|(key, _)| key.clone()));
        }
        self.schedule()
    }

    pub fn drop_pending_frames(&mut self) {
        self.queue
            .retain(|entry| !matches!(entry, Entry::Frame(..)));
        self.frame_bytes = 0;
    }

    pub fn page_did_unload(&mut self) {
        self.generation += 1;
        self.page_ready = false;
        self.flush_pending = false;
        if let Some(InFlight::App(message)) = self.in_flight.take() {
            self.queue.push_front(Entry::Message(message, Scope::App));
        }
        self.queue
            .retain(|entry| matches!(entry, Entry::Message(_, Scope::App)));
        self.frame_bytes = 0;
    }

    pub fn next_message(&mut self) -> Option<Value> {
        self.flush_pending = false;
        if !self.page_ready || self.in_flight.is_some() {
            return None;
        }
        if let Some((_, event)) = self.states.iter().find(|(key, _)| self.dirty.remove(key)) {
            self.in_flight = Some(InFlight::State);
            return Some(event.clone());
        }

        match self.queue.pop_front()? {
            Entry::Message(message, Scope::App) => {
                self.in_flight = Some(InFlight::App(message.clone()));
                Some(message)
            }
            Entry::Message(message, Scope::Document) => {
                self.in_flight = Some(InFlight::Document);
                Some(message)
            }
            Entry::Frame(first, bytes) => {
                self.in_flight = Some(InFlight::Document);
                Some(self.take_frames(first, bytes))
            }
        }
    }

    pub fn completed(&mut self, generation: u64) -> Action {
        if generation != self.generation || self.in_flight.take().is_none() {
            return Action::None;
        }
        self.schedule()
    }

    fn take_frames(&mut self, first: Value, mut total_bytes: usize) -> Value {
        let mut frames = vec![first];
        while let Some(Entry::Frame(_, bytes)) = self.queue.front() {
            if total_bytes + bytes > self.frame_batch_bytes {
                break;
            }
            let Some(Entry::Frame(frame, bytes)) = self.queue.pop_front() else {
                unreachable!("front is a frame");
            };
            frames.push(frame);
            total_bytes += bytes;
        }
        self.frame_bytes -= total_bytes;
        json!({ "type": "event", "event": "socket.frames", "payload": { "frames": frames } })
    }

    fn schedule(&mut self) -> Action {
        if !self.page_ready
            || self.in_flight.is_some()
            || self.flush_pending
            || (self.dirty.is_empty() && self.queue.is_empty())
        {
            return Action::None;
        }
        self.flush_pending = true;
        Action::Flush
    }
}

fn state_key(event: &Value) -> Option<String> {
    let name = event.get("event")?.as_str()?;
    let payload = &event["payload"];
    Some(match name {
        "userApp.state" => format!("{name}:{}", payload["appId"].as_str()?),
        "pluginSurface.state" => format!(
            "{name}:{}/{}",
            payload["pluginId"].as_str()?,
            payload["surface"].as_str()?
        ),
        _ => name.to_owned(),
    })
}

#[cfg(test)]
mod tests;
