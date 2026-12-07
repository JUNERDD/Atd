//! Typed K2 outbound frames (`ShellFrameSchema` + `ChunkFrameSchema`: shell → extension).

use super::{
    CHROME_CHANNEL_PROTOCOL, CaptureSelection, ChromePrefs, ConnId, K2Chunk, K2PairState,
    K2Pointer, K2Welcome, RunView,
};
use serde::{Serialize, Serializer};
use serde_json::{Value, json};
use std::io;

/// Typed shell-to-extension K2 frame (`{ "v": 1, "t": "<type>", ... }`).
#[derive(Clone, Debug, PartialEq)]
pub enum K2OutboundFrame {
    Welcome(Box<K2Welcome>),
    PairState(K2PairState),
    Unpaired,
    Prefs(ChromePrefs),
    Sites {
        origins: Vec<String>,
    },
    Runs {
        runs: Vec<RunView>,
    },
    Pointer(K2Pointer),
    TabHand {
        run_id: String,
        tab_id: u64,
    },
    TabOpen {
        request_id: String,
        run_id: String,
        url: String,
    },
    CdpOpen {
        conn: ConnId,
        selection: Option<CaptureSelection>,
    },
    CdpClose {
        conn: ConnId,
    },
    Cdp {
        conn: ConnId,
        msg: String,
    },
    AskAccepted {
        request_id: String,
        task_id: String,
        run_id: String,
    },
    AskFailed {
        request_id: String,
        reason: String,
    },
    Error {
        reference: Option<String>,
        code: String,
        message: String,
    },
    Chunk(K2Chunk),
}

impl K2OutboundFrame {
    pub fn frame_type(&self) -> &'static str {
        match self {
            Self::Welcome(_) => "welcome",
            Self::PairState(_) => "pair.state",
            Self::Unpaired => "unpaired",
            Self::Prefs(_) => "prefs",
            Self::Sites { .. } => "sites",
            Self::Runs { .. } => "runs",
            Self::Pointer(_) => "pointer",
            Self::TabHand { .. } => "tab.hand",
            Self::TabOpen { .. } => "tab.open",
            Self::CdpOpen { .. } => "cdp.open",
            Self::CdpClose { .. } => "cdp.close",
            Self::Cdp { .. } => "cdp",
            Self::AskAccepted { .. } => "ask.accepted",
            Self::AskFailed { .. } => "ask.failed",
            Self::Error { .. } => "error",
            Self::Chunk(_) => "chunk",
        }
    }

    pub fn to_value(&self) -> Value {
        let mut body = match self {
            Self::Welcome(w) => serde_json::to_value(w).expect("serializable K2Welcome"),
            Self::PairState(p) => serde_json::to_value(p).expect("serializable K2PairState"),
            Self::Unpaired => json!({}),
            Self::Prefs(p) => serde_json::to_value(p).expect("serializable ChromePrefs"),
            Self::Sites { origins } => json!({"origins": origins}),
            Self::Runs { runs } => json!({"runs": runs}),
            Self::Pointer(p) => serde_json::to_value(p).expect("serializable K2Pointer"),
            Self::TabHand { run_id, tab_id } => json!({"runId": run_id, "tabId": tab_id}),
            Self::TabOpen {
                request_id,
                run_id,
                url,
            } => json!({"requestId": request_id, "runId": run_id, "url": url}),
            Self::CdpOpen { conn, selection } => {
                let mut m = json!({"conn": conn});
                if let Some(sel) = selection {
                    m["selection"] = serde_json::to_value(sel).expect("serializable selection");
                }
                m
            }
            Self::CdpClose { conn } => json!({"conn": conn}),
            Self::Cdp { conn, msg } => json!({"conn": conn, "msg": msg}),
            Self::AskAccepted {
                request_id,
                task_id,
                run_id,
            } => json!({"requestId": request_id, "taskId": task_id, "runId": run_id}),
            Self::AskFailed { request_id, reason } => {
                json!({"requestId": request_id, "reason": reason})
            }
            Self::Error {
                reference,
                code,
                message,
            } => {
                let mut m = json!({"code": code, "message": message});
                if let Some(r) = reference {
                    m["ref"] = json!(r);
                }
                m
            }
            Self::Chunk(c) => serde_json::to_value(c).expect("serializable K2Chunk"),
        };
        let map = body.as_object_mut().expect("K2 outbound body is an object");
        map.insert("v".into(), json!(CHROME_CHANNEL_PROTOCOL));
        map.insert("t".into(), json!(self.frame_type()));
        body
    }

    pub fn to_json_string(&self) -> io::Result<String> {
        serde_json::to_string(&self.to_value()).map_err(io::Error::from)
    }
}

impl Serialize for K2OutboundFrame {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.to_value().serialize(serializer)
    }
}
