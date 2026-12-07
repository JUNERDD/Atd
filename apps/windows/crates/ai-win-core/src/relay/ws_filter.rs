use serde::{Deserialize, Deserializer};

use crate::bridge::generated::Integer;

pub const MAX_UPSTREAM_TEXT_BYTES: usize = 64 * 1024;
pub const POLICY_VIOLATION: u16 = 1008;
const MAX_SUBSCRIBED_TASKS: usize = 100;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
enum UpstreamFrame {
    Ping {},
    Subscribe {
        epoch: Integer,
        seq: Integer,
        #[serde(rename = "taskIds", default, deserialize_with = "present_task_ids")]
        task_ids: Option<Vec<String>>,
    },
}

/// The renderer asks for task replay only. Status and task activity subscriptions are shell
/// control traffic and never cross this pipe.
pub fn allowed_text(text: &str) -> bool {
    if text.len() > MAX_UPSTREAM_TEXT_BYTES || !text.trim_start().starts_with('{') {
        return false;
    }
    serde_json::from_str::<UpstreamFrame>(text).is_ok_and(|frame| match frame {
        UpstreamFrame::Ping {} => true,
        UpstreamFrame::Subscribe {
            epoch,
            seq,
            task_ids,
        } => {
            epoch.0 >= 0
                && seq.0 >= 0
                && task_ids.is_none_or(|ids| {
                    ids.len() <= MAX_SUBSCRIBED_TASKS
                        && ids.iter().all(|id| {
                            (1..=128).contains(&id.len())
                                && id.bytes().all(|byte| {
                                    byte.is_ascii_alphanumeric() || b"-_".contains(&byte)
                                })
                        })
                })
        }
    })
}

fn present_task_ids<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Vec<String>>, D::Error> {
    Vec::<String>::deserialize(deserializer).map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permits_stream_client_cursor_and_only_renderer_task_subscriptions() {
        assert!(allowed_text(r#"{ "type": "ping" }"#));
        assert!(allowed_text(r#"{"type":"subscribe","epoch":1,"seq":5}"#));
        assert!(allowed_text(
            r#"{"type":"subscribe","epoch":1.0,"seq":5,"taskIds":["task_1","a-b"]}"#
        ));
        for text in [
            "[]",
            r#"["ping"]"#,
            r#"{"type":"capability.declare"}"#,
            r#"{"type":"ping","cursor":0}"#,
            r#"{"type":"ping","type":"subscribe"}"#,
            r#"{"type":null}"#,
            r#"{"type":"subscribe"}"#,
            r#"{"type":"subscribe","epoch":0,"seq":0,"status":true}"#,
            r#"{"type":"subscribe","epoch":0,"seq":0,"taskActivity":true}"#,
            r#"{"type":"subscribe","epoch":0,"seq":0,"seq":1}"#,
            r#"{"type":"subscribe","epoch":0,"seq":0,"taskIds":[],"taskIds":[]}"#,
            r#"{"type":"subscribe","epoch":0,"seq":0,"taskIds":null}"#,
            r#"{"type":"subscribe","epoch":0,"seq":0,"taskIds":["bad id"]}"#,
            r#"{"type":"subscribe","epoch":0,"seq":0,"taskIds":[""]}"#,
            r#"{"type":"subscribe","epoch":0,"seq":0.5}"#,
            r#"{"type":"subscribe","epoch":-1,"seq":0}"#,
        ] {
            assert!(!allowed_text(text), "{text}");
        }
        let excessive = serde_json::json!({
            "type": "subscribe", "epoch": 0, "seq": 0,
            "taskIds": vec!["task"; MAX_SUBSCRIBED_TASKS + 1],
        });
        assert!(!allowed_text(&excessive.to_string()));
    }

    #[test]
    fn counts_utf8_bytes_at_the_transport_limit() {
        let ping = r#"{"type":"ping"}"#;
        let mut frame = format!("{}{ping}", " ".repeat(MAX_UPSTREAM_TEXT_BYTES - ping.len()));
        assert!(allowed_text(&frame));
        frame.push(' ');
        assert!(!allowed_text(&frame));
    }
}
