use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

pub const MAX_PATHS: usize = 4096;
pub const MAX_SELECTION_BYTES: u64 = 16 * 1024 * 1024;
const MAX_FRAME: usize = 4096;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "command", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Command {
    ShowPanel,
    WidgetBoard,
    AddFiles { ticket: Ticket },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String")]
pub struct Ticket(String);

impl TryFrom<String> for Ticket {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        if value.len() == 28
            && value.ends_with(".json")
            && value[..23].bytes().all(|b| b.is_ascii_alphanumeric())
        {
            Ok(Self(value))
        } else {
            Err("Invalid Explorer handoff ticket.")
        }
    }
}

impl Ticket {
    pub fn name(&self) -> &str {
        &self.0
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "command", rename_all = "kebab-case", deny_unknown_fields)]
enum Envelope {
    ShowPanel { version: u32 },
    WidgetBoard { version: u32 },
    AddFiles { version: u32, ticket: Ticket },
}

pub fn encode(command: Command) -> Vec<u8> {
    let request = match command {
        Command::ShowPanel => Envelope::ShowPanel { version: 1 },
        Command::WidgetBoard => Envelope::WidgetBoard { version: 1 },
        Command::AddFiles { ticket } => Envelope::AddFiles { version: 1, ticket },
    };
    let body = serde_json::to_vec(&request).expect("The fixed-layout activation serializes.");
    let mut frame = Vec::with_capacity(body.len() + 4);
    frame.extend_from_slice(&(body.len() as u32).to_le_bytes());
    frame.extend_from_slice(&body);
    frame
}

#[derive(Debug, Default)]
pub struct Frame(Vec<u8>);

impl Frame {
    pub fn push(&mut self, bytes: &[u8]) -> Option<Result<Command, &'static str>> {
        if self.0.len().saturating_add(bytes.len()) > MAX_FRAME + 4 {
            return Some(Err("Oversized activation frame."));
        }
        self.0.extend_from_slice(bytes);
        let length = u32::from_le_bytes(self.0.get(..4)?.try_into().ok()?) as usize;
        if !(1..=MAX_FRAME).contains(&length) || self.0.len() > length + 4 {
            return Some(Err("Invalid activation length."));
        }
        if self.0.len() < length + 4 {
            return None;
        }
        Some(match serde_json::from_slice::<Envelope>(&self.0[4..]) {
            Ok(Envelope::ShowPanel { version: 1 }) => Ok(Command::ShowPanel),
            Ok(Envelope::WidgetBoard { version: 1 }) => Ok(Command::WidgetBoard),
            Ok(Envelope::AddFiles { version: 1, ticket }) => Ok(Command::AddFiles { ticket }),
            _ => Err("Invalid activation request."),
        })
    }
}

/// A sliding debounce admits a bounded burst even if requests keep arriving.
#[derive(Debug)]
pub struct Burst<T> {
    pending: Vec<T>,
    first: Option<Instant>,
    last: Option<Instant>,
}

impl<T> Default for Burst<T> {
    fn default() -> Self {
        Self {
            pending: Vec::new(),
            first: None,
            last: None,
        }
    }
}

impl<T> Burst<T> {
    pub fn has_room(&self) -> bool {
        self.pending.len() < MAX_PATHS
    }

    pub fn push(&mut self, at: Instant, item: T) -> bool {
        if !self.has_room() {
            return false;
        }
        self.first.get_or_insert(at);
        self.last = Some(at);
        self.pending.push(item);
        true
    }

    pub fn take_ready(&mut self, now: Instant) -> Option<Vec<T>> {
        if now.duration_since(self.last?) < Duration::from_millis(150)
            && now.duration_since(self.first?) < Duration::from_secs(2)
            && self.pending.len() < MAX_PATHS
        {
            return None;
        }
        self.first = None;
        self.last = None;
        Some(std::mem::take(&mut self.pending))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_frames_forward_a_ticket_and_wake() {
        let ticket = "a".repeat(23) + ".json";
        for command in [
            Command::ShowPanel,
            Command::WidgetBoard,
            Command::AddFiles {
                ticket: ticket.try_into().unwrap(),
            },
        ] {
            let bytes = encode(command.clone());
            for split in 0..bytes.len() {
                let mut frame = Frame::default();
                assert_eq!(frame.push(&bytes[..split]), None);
                assert_eq!(frame.push(&bytes[split..]), Some(Ok(command.clone())));
            }
        }
    }

    #[test]
    fn refuses_traversal_unknown_fields_duplicates_and_trailing_data() {
        for request in [
            r#"{"version":1,"command":"add-files","ticket":"../outside.json"}"#,
            r#"{"version":1,"command":"show-panel","unexpected":true}"#,
            r#"{"version":1,"version":1,"command":"show-panel"}"#,
            r#"{"version":1,"command":"show-panel","command":"show-panel"}"#,
            r#"{"version":2,"command":"show-panel"}"#,
        ] {
            let mut bytes = Vec::from((request.len() as u32).to_le_bytes());
            bytes.extend_from_slice(request.as_bytes());
            assert!(Frame::default().push(&bytes).unwrap().is_err(), "{request}");
        }
        let mut bytes = encode(Command::ShowPanel);
        bytes.push(0);
        assert!(Frame::default().push(&bytes).unwrap().is_err());
    }

    #[test]
    fn slides_from_last_classic_request_and_flushes_a_continuous_burst() {
        let start = Instant::now();
        let mut burst = Burst::default();
        burst.push(start, 1);
        burst.push(start + Duration::from_millis(125), 2);
        assert_eq!(burst.take_ready(start + Duration::from_millis(150)), None);
        assert_eq!(
            burst.take_ready(start + Duration::from_millis(275)),
            Some(vec![1, 2])
        );
        burst.push(start, 3);
        burst.push(start + Duration::from_millis(1999), 4);
        assert_eq!(
            burst.take_ready(start + Duration::from_secs(2)),
            Some(vec![3, 4])
        );
    }
}
