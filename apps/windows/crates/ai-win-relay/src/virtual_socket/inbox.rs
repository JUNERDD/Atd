use std::collections::VecDeque;

use ai_win_core::bridge::backlog::{FRAME_BACKLOG_LIMIT, FrameCost};
use serde_json::{Value, json};

#[derive(Debug)]
pub(super) enum Frame {
    Open,
    Text(String),
    Close(u16, String),
}

impl Frame {
    pub(super) fn close(code: u16, reason: &str) -> Self {
        Self::Close(code, reason.into())
    }

    pub(super) fn json(self, id: String) -> Value {
        match self {
            Self::Open => json!({ "kind": "open", "socketId": id }),
            Self::Text(data) => {
                let mut frame = json!({ "kind": "message", "socketId": id });
                frame["data"] = Value::String(data);
                frame
            }
            Self::Close(code, reason) => {
                json!({ "kind": "close", "socketId": id, "code": code, "reason": reason })
            }
        }
    }
}

#[derive(Default, Debug)]
pub(super) struct Inbox {
    pub(super) frames: VecDeque<(String, u64, Frame)>,
    pub(super) dropped_control: bool,
    cost: FrameCost,
}

impl Inbox {
    pub(super) fn push(&mut self, id: &str, generation: u64, frame: Frame) -> bool {
        let (payload, reason) = match &frame {
            Frame::Open => (0, 0),
            Frame::Text(text) => (text.len(), 0),
            Frame::Close(_, reason) => (0, reason.len()),
        };
        let cost = self.cost + FrameCost::new(payload, id.len(), reason);
        let text = matches!(frame, Frame::Text(_));
        // Once buffered text drains, admit one complete service message even above the soft
        // watermark. Opens and closes have no payload, so they do not consume that allowance.
        if cost.exceeds_hard_limit()
            || (text
                && self.cost.payload_bytes() != 0
                && cost.payload_bytes() > FRAME_BACKLOG_LIMIT)
        {
            self.dropped_control |= !text;
            return false;
        }
        self.frames.push_back((id.to_owned(), generation, frame));
        self.cost = cost;
        true
    }
}
