//! Typed K2 inbound frames (`ExtensionFrameSchema`: extension → shell).

use super::{
    CHROME_CHANNEL_PROTOCOL, ConnId, DiagBatch, FollowUpKind, K2Ask, K2Hello, K2TabState, OwnInput,
    TabReleaseReason,
};
use serde::{
    Deserialize, Deserializer,
    de::{self, DeserializeOwned},
};
use serde_json::Value;

/// Typed extension-to-shell K2 frame (`v == 1`). Unknown `t` values decode to [`Self::Unknown`].
#[derive(Clone, Debug, PartialEq)]
pub enum K2InboundFrame {
    Hello(Box<K2Hello>),
    PairRequest {
        code: String,
    },
    PairCancel,
    Ask(Box<K2Ask>),
    RunStop {
        task_id: String,
        run_id: String,
    },
    RunHold {
        task_id: String,
        run_id: String,
        tab_id: u64,
        held: bool,
        own_input: Option<OwnInput>,
    },
    RequestAnswer {
        task_id: String,
        request_id: String,
        revision: u64,
        answer: Value,
        own_input: Option<OwnInput>,
    },
    RunFollowUp {
        task_id: String,
        kind: FollowUpKind,
    },
    SiteSet {
        origin: String,
        allowed: bool,
    },
    AppOpen {
        task_id: Option<String>,
    },
    SettingsOpen,
    TabState(Box<K2TabState>),
    TabReleased {
        tab_id: u64,
        reason: TabReleaseReason,
    },
    TabOpened {
        request_id: String,
        tab_id: u64,
        target_id: String,
    },
    TabOpenFailed {
        request_id: String,
        reason: String,
    },
    TabHanded {
        run_id: String,
        tab_id: u64,
        target_id: String,
    },
    RunDismiss {
        task_id: String,
        run_id: String,
    },
    Cdp {
        conn: ConnId,
        msg: String,
    },
    CdpSettled {
        conn: ConnId,
        proof: String,
    },
    DiagBatch(DiagBatch),
    Unknown {
        t: String,
    },
}

impl K2InboundFrame {
    pub fn frame_type(&self) -> &str {
        match self {
            Self::Hello(_) => "hello",
            Self::PairRequest { .. } => "pair.request",
            Self::PairCancel => "pair.cancel",
            Self::Ask(_) => "ask",
            Self::RunStop { .. } => "run.stop",
            Self::RunHold { .. } => "run.hold",
            Self::RequestAnswer { .. } => "request.answer",
            Self::RunFollowUp { .. } => "run.followUp",
            Self::SiteSet { .. } => "site.set",
            Self::AppOpen { .. } => "app.open",
            Self::SettingsOpen => "settings.open",
            Self::TabState(_) => "tab.state",
            Self::TabReleased { .. } => "tab.released",
            Self::TabOpened { .. } => "tab.opened",
            Self::TabOpenFailed { .. } => "tab.openFailed",
            Self::TabHanded { .. } => "tab.handed",
            Self::RunDismiss { .. } => "run.dismiss",
            Self::Cdp { .. } => "cdp",
            Self::CdpSettled { .. } => "cdp.settled",
            Self::DiagBatch(_) => "diag.batch",
            Self::Unknown { t } => t,
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "t")]
enum KnownInbound {
    #[serde(rename = "hello")]
    Hello(Box<K2Hello>),
    #[serde(rename = "pair.request")]
    PairRequest { code: String },
    #[serde(rename = "pair.cancel")]
    PairCancel,
    #[serde(rename = "ask")]
    Ask(Box<K2Ask>),
    #[serde(rename = "run.stop", rename_all = "camelCase")]
    RunStop { task_id: String, run_id: String },
    #[serde(rename = "run.hold", rename_all = "camelCase")]
    RunHold {
        task_id: String,
        run_id: String,
        tab_id: u64,
        held: bool,
        #[serde(default)]
        own_input: Option<OwnInput>,
    },
    #[serde(rename = "request.answer", rename_all = "camelCase")]
    RequestAnswer {
        task_id: String,
        request_id: String,
        revision: u64,
        answer: Value,
        #[serde(default)]
        own_input: Option<OwnInput>,
    },
    #[serde(rename = "run.followUp", rename_all = "camelCase")]
    RunFollowUp { task_id: String, kind: FollowUpKind },
    #[serde(rename = "site.set", rename_all = "camelCase")]
    SiteSet { origin: String, allowed: bool },
    #[serde(rename = "app.open", rename_all = "camelCase")]
    AppOpen {
        #[serde(default)]
        task_id: Option<String>,
    },
    #[serde(rename = "settings.open")]
    SettingsOpen,
    #[serde(rename = "tab.state")]
    TabState(Box<K2TabState>),
    #[serde(rename = "tab.released", rename_all = "camelCase")]
    TabReleased {
        tab_id: u64,
        reason: TabReleaseReason,
    },
    #[serde(rename = "tab.opened", rename_all = "camelCase")]
    TabOpened {
        request_id: String,
        tab_id: u64,
        target_id: String,
    },
    #[serde(rename = "tab.openFailed", rename_all = "camelCase")]
    TabOpenFailed { request_id: String, reason: String },
    #[serde(rename = "tab.handed", rename_all = "camelCase")]
    TabHanded {
        run_id: String,
        tab_id: u64,
        target_id: String,
    },
    #[serde(rename = "run.dismiss", rename_all = "camelCase")]
    RunDismiss { task_id: String, run_id: String },
    #[serde(rename = "cdp", rename_all = "camelCase")]
    Cdp { conn: ConnId, msg: String },
    #[serde(rename = "cdp.settled", rename_all = "camelCase")]
    CdpSettled { conn: ConnId, proof: String },
    #[serde(rename = "diag.batch")]
    DiagBatch(DiagBatch),
}

fn parse_body<T: DeserializeOwned, E: de::Error>(raw: Value) -> Result<T, E> {
    serde_json::from_value(raw).map_err(E::custom)
}

const KNOWN_TYPES: &[&str] = &[
    "hello",
    "pair.request",
    "pair.cancel",
    "ask",
    "run.stop",
    "run.hold",
    "request.answer",
    "run.followUp",
    "site.set",
    "app.open",
    "settings.open",
    "tab.state",
    "tab.released",
    "tab.opened",
    "tab.openFailed",
    "tab.handed",
    "run.dismiss",
    "cdp",
    "cdp.settled",
    "diag.batch",
];

impl<'de> Deserialize<'de> for K2InboundFrame {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = Value::deserialize(deserializer)?;
        let obj = raw
            .as_object()
            .ok_or_else(|| de::Error::custom("K2 frame must be a JSON object"))?;
        if obj.get("v").and_then(Value::as_u64) != Some(u64::from(CHROME_CHANNEL_PROTOCOL)) {
            return Err(de::Error::custom("invalid K2 protocol version"));
        }
        let t = obj
            .get("t")
            .and_then(Value::as_str)
            .filter(|s| (1..=64).contains(&s.len()))
            .ok_or_else(|| de::Error::custom("missing or invalid K2 frame type"))?
            .to_owned();
        if !KNOWN_TYPES.contains(&t.as_str()) {
            return Ok(Self::Unknown { t });
        }
        Ok(match parse_body::<KnownInbound, D::Error>(raw)? {
            KnownInbound::Hello(h) => Self::Hello(h),
            KnownInbound::PairRequest { code } if code.len() == 4 => Self::PairRequest { code },
            KnownInbound::PairRequest { .. } => {
                return Err(de::Error::custom("pair.request code must be 4 chars"));
            }
            KnownInbound::PairCancel => Self::PairCancel,
            KnownInbound::Ask(a) => Self::Ask(a),
            KnownInbound::RunStop { task_id, run_id } => Self::RunStop { task_id, run_id },
            KnownInbound::RunHold {
                task_id,
                run_id,
                tab_id,
                held,
                own_input,
            } => Self::RunHold {
                task_id,
                run_id,
                tab_id,
                held,
                own_input,
            },
            KnownInbound::RequestAnswer {
                task_id,
                request_id,
                revision,
                answer,
                own_input,
            } => Self::RequestAnswer {
                task_id,
                request_id,
                revision,
                answer,
                own_input,
            },
            KnownInbound::RunFollowUp { task_id, kind } => Self::RunFollowUp { task_id, kind },
            KnownInbound::SiteSet { origin, allowed } => Self::SiteSet { origin, allowed },
            KnownInbound::AppOpen { task_id } => Self::AppOpen { task_id },
            KnownInbound::SettingsOpen => Self::SettingsOpen,
            KnownInbound::TabState(s) => Self::TabState(s),
            KnownInbound::TabReleased { tab_id, reason } => Self::TabReleased { tab_id, reason },
            KnownInbound::TabOpened {
                request_id,
                tab_id,
                target_id,
            } => Self::TabOpened {
                request_id,
                tab_id,
                target_id,
            },
            KnownInbound::TabOpenFailed { request_id, reason } => {
                Self::TabOpenFailed { request_id, reason }
            }
            KnownInbound::TabHanded {
                run_id,
                tab_id,
                target_id,
            } => Self::TabHanded {
                run_id,
                tab_id,
                target_id,
            },
            KnownInbound::RunDismiss { task_id, run_id } => Self::RunDismiss { task_id, run_id },
            KnownInbound::Cdp { conn, msg } => Self::Cdp { conn, msg },
            KnownInbound::CdpSettled { conn, proof } => Self::CdpSettled { conn, proof },
            KnownInbound::DiagBatch(d) => Self::DiagBatch(d),
        })
    }
}
