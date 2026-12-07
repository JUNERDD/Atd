//! Typed K2 Chrome channel wire protocol (`CHROME_CHANNEL_PROTOCOL = 1`), mirroring
//! `apps/chrome-extension/src/channel/{protocol,payloads,diagnostics}.ts` and `AIChromeChannelKit`.

pub mod diagnostics;
pub mod inbound;
pub mod inbound_payloads;
pub mod outbound;
pub mod outbound_payloads;

pub use diagnostics::*;
pub use inbound::*;
pub use inbound_payloads::*;
pub use outbound::*;
pub use outbound_payloads::*;

use serde::{Deserialize, Deserializer, Serialize, Serializer, de};

pub const CHROME_CHANNEL_PROTOCOL: u8 = 1;
pub const SELECTED_CAPTURE_V1: u8 = 1;

/// Worker CDP connection identifier (`ConnIdSchema`: string `1..=128` or integer).
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ConnId(String);

impl ConnId {
    pub fn new(value: impl Into<String>) -> Option<Self> {
        let value = value.into();
        (1..=128).contains(&value.len()).then_some(Self(value))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl From<i64> for ConnId {
    fn from(value: i64) -> Self {
        Self(value.to_string())
    }
}

impl AsRef<str> for ConnId {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

impl Serialize for ConnId {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.0)
    }
}

impl<'de> Deserialize<'de> for ConnId {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Raw {
            Text(String),
            Number(i64),
        }
        match Raw::deserialize(deserializer)? {
            Raw::Text(s) if (1..=128).contains(&s.len()) => Ok(Self(s)),
            Raw::Text(_) => Err(de::Error::custom("invalid K2 conn length")),
            Raw::Number(n) => Ok(Self(n.to_string())),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSelection {
    pub tab_id: u64,
    pub run_id: String,
    pub target_id: String,
    pub url: String,
    pub proof: String,
    pub deadline: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChromeFlavor {
    Release,
    Dev,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum ChromeLanguage {
    #[serde(rename = "en")]
    En,
    #[serde(rename = "zh-CN")]
    ZhCn,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChromePrefs {
    pub language: ChromeLanguage,
    pub glow_effects: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedElement {
    pub selector: String,
    pub label: String,
    pub text: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key_down: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left_mouse_down: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub right_mouse_down: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub other_mouse_down: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scroll_wheel: Option<f64>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn roundtrips_hello_with_selected_capture_v1_and_rejects_unknown_selected_capture_version() {
        let raw = json!({
            "v": 1,
            "t": "hello",
            "installationId": "inst-1",
            "extensionVersion": "0.13.0",
            "build": "stamp-1",
            "flavor": "dev",
            "chromeVersion": "134.0",
            "fileAccess": false,
            "scopedSiteAccess": true,
            "selectedCapture": 1,
            "profile": {"label": "Default"}
        });
        let parsed: K2InboundFrame = serde_json::from_value(raw).unwrap();
        let K2InboundFrame::Hello(hello) = parsed else {
            panic!("expected hello frame");
        };
        assert!(hello.supports_selected_capture());
        assert_eq!(hello.selected_capture, Some(SELECTED_CAPTURE_V1));

        let bad = json!({
            "v": 1,
            "t": "hello",
            "installationId": "inst-1",
            "extensionVersion": "0.13.0",
            "flavor": "dev",
            "chromeVersion": "134.0",
            "fileAccess": false,
            "selectedCapture": 2,
            "profile": {"label": "Default"}
        });
        assert!(serde_json::from_value::<K2InboundFrame>(bad).is_err());
    }

    #[test]
    fn decodes_inbound_cdp_settled_and_unknown_tag_while_rejecting_bad_version() {
        let settled: K2InboundFrame = serde_json::from_value(json!({
            "v": 1,
            "t": "cdp.settled",
            "conn": 42,
            "proof": "a".repeat(64)
        }))
        .unwrap();
        assert!(
            matches!(settled, K2InboundFrame::CdpSettled { ref conn, .. } if conn.as_str() == "42")
        );

        let future: K2InboundFrame = serde_json::from_value(json!({
            "v": 1,
            "t": "future.event",
            "extra": true
        }))
        .unwrap();
        assert_eq!(
            future,
            K2InboundFrame::Unknown {
                t: "future.event".into()
            }
        );

        assert!(
            serde_json::from_value::<K2InboundFrame>(json!({"v": 2, "t": "pair.cancel"})).is_err()
        );
    }

    #[test]
    fn serializes_outbound_frames_with_protocol_v1_envelope() {
        let open = K2OutboundFrame::CdpOpen {
            conn: ConnId::new("conn-1").unwrap(),
            selection: Some(CaptureSelection {
                tab_id: 7,
                run_id: "run-1".into(),
                target_id: "target-1".into(),
                url: "https://example.com/".into(),
                proof: "b".repeat(64),
                deadline: 1_900_000_000_000,
            }),
        };
        let v = open.to_value();
        assert_eq!(v["v"], 1);
        assert_eq!(v["t"], "cdp.open");
        assert_eq!(v["conn"], "conn-1");
        assert_eq!(v["selection"]["tabId"], 7);

        let prefs = K2OutboundFrame::Prefs(ChromePrefs {
            language: ChromeLanguage::ZhCn,
            glow_effects: true,
        })
        .to_value();
        assert_eq!(
            prefs,
            json!({"v": 1, "t": "prefs", "language": "zh-CN", "glowEffects": true})
        );
    }
}
