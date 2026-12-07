use crate::framing::Framing;
use serde::Deserialize;

const LIMIT: u32 = 4096;
const PIPE: Framing = Framing::LittleEndian { limit: LIMIT };
const SHOW: &[u8] = br#"{"version":1,"command":"show-panel"}"#;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Activation {
    version: u32,
    command: Command,
}
#[derive(Deserialize)]
enum Command {
    #[serde(rename = "show-panel")]
    Show,
}

pub fn show_frame() -> Vec<u8> {
    let mut data = Vec::new();
    PIPE.write(&mut data, SHOW).expect("Fixed activation frame");
    data
}

#[derive(Default)]
pub struct ActivationFrame(Vec<u8>);
impl std::fmt::Debug for ActivationFrame {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ActivationFrame")
            .field("bytes", &self.0.len())
            .finish_non_exhaustive()
    }
}
impl ActivationFrame {
    /// None means the client still owes bytes. A completed or invalid message ends the connection.
    pub fn push(&mut self, part: &[u8]) -> Option<bool> {
        if self.0.len().saturating_add(part.len()) > LIMIT as usize + 4 {
            return Some(false);
        }
        self.0.extend_from_slice(part);
        let header: [u8; 4] = self.0.get(..4)?.try_into().ok()?;
        let length = u32::from_le_bytes(header);
        if !(1..=LIMIT).contains(&length) {
            return Some(false);
        }
        let expected = length as usize + 4;
        if self.0.len() < expected {
            return None;
        }
        Some(
            self.0.len() == expected
                && serde_json::from_slice::<Activation>(&self.0[4..]).is_ok_and(|request| {
                    request.version == 1 && matches!(request.command, Command::Show)
                }),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wake_accepts_split_prefix_and_body() {
        let frame = show_frame();
        for split in 0..frame.len() {
            let mut read = ActivationFrame::default();
            assert_eq!(read.push(&frame[..split]), None);
            assert_eq!(read.push(&frame[split..]), Some(true));
        }
    }
    #[test]
    fn invalid_lengths_unknown_fields_and_trailing_bytes_are_refused() {
        for wire in [[0; 4], [255; 4]] {
            assert_eq!(ActivationFrame::default().push(&wire), Some(false));
        }
        for bad in [
            br#"{"version":2,"command":"show-panel"}"#.as_slice(),
            br#"{"version":1,"command":"show-panel","extra":true}"#,
            br#"{"version":1,"command":"show-panel","command":"show-panel"}"#,
        ] {
            let mut buf = Vec::new();
            PIPE.write(&mut buf, bad).unwrap();
            assert_eq!(ActivationFrame::default().push(&buf), Some(false));
        }
        let mut frame = show_frame();
        frame.push(0);
        assert_eq!(ActivationFrame::default().push(&frame), Some(false));
    }
}
