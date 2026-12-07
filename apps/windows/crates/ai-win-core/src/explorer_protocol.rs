//! Canonical single-instance activation and Explorer `add-files` wire schema, COM CLSIDs, and menu labels.

use crate::framing::{Framing, IncrementalFrame};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
pub use win_path::is_reserved_dos_device_name;

pub const MAX_PATHS: usize = 4096;
pub const MAX_SELECTION_BYTES: u64 = 16 * 1024 * 1024;
pub const ACTIVATION_FRAMING: Framing = Framing::LittleEndian { limit: 4096 };

pub const RELEASE_CLASS_U128: u128 = 0x3083fff9_d106_4869_85c7_1b93269c07a8;
pub const DEVELOPMENT_CLASS_U128: u128 = 0x872d9514_14d4_417b_9cdf_32a319d16892;

pub const CLASS_U128: u128 = if cfg!(debug_assertions) {
    DEVELOPMENT_CLASS_U128
} else {
    RELEASE_CLASS_U128
};

pub const CLASS_ID: &str = if cfg!(debug_assertions) {
    "872D9514-14D4-417B-9CDF-32A319D16892"
} else {
    "3083FFF9-D106-4869-85C7-1B93269C07A8"
};

pub const KNOWN_MENU_LABELS: &[&str] = &[
    "添加到 Atd Dev",
    "添加到 Atd",
    "Add to Atd Dev",
    "Add to Atd",
];

pub const fn menu_label_for_chinese(chinese: bool) -> &'static str {
    match (chinese, cfg!(debug_assertions)) {
        (true, true) => "添加到 Atd Dev",
        (true, false) => "添加到 Atd",
        (false, true) => "Add to Atd Dev",
        (false, false) => "Add to Atd",
    }
}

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
    ACTIVATION_FRAMING
        .encode(&body)
        .expect("The fixed-layout activation fits ACTIVATION_FRAMING.")
}

#[derive(Debug)]
pub struct Frame(IncrementalFrame);

impl Default for Frame {
    fn default() -> Self {
        Self(IncrementalFrame::new(ACTIVATION_FRAMING))
    }
}

impl Frame {
    pub fn push(&mut self, bytes: &[u8]) -> Option<Result<Command, &'static str>> {
        let payload = match self.0.push(bytes)? {
            Ok(payload) => payload,
            Err(reason) => return Some(Err(reason)),
        };
        Some(match serde_json::from_slice::<Envelope>(payload) {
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

    #[test]
    fn recognizes_reserved_dos_device_names_and_canonical_menu_labels() {
        for reserved in [
            "CON",
            "con.txt",
            "CON .txt",
            "CLOCK$",
            "COM0",
            "LPT0",
            "COM¹.txt",
        ] {
            assert!(is_reserved_dos_device_name(reserved), "{reserved}");
        }
        for safe in ["CONSOLE", "COM10", "LPT10", "clock", "normal.txt"] {
            assert!(!is_reserved_dos_device_name(safe), "{safe}");
        }
        assert!(KNOWN_MENU_LABELS.contains(&menu_label_for_chinese(true)));
        assert!(KNOWN_MENU_LABELS.contains(&menu_label_for_chinese(false)));
    }
}
