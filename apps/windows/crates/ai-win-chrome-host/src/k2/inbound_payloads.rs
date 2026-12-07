//! Typed K2 inbound payloads (`K2Hello`, `K2Ask`, `K2TabState`), mirroring `channel/payloads.ts`.

use super::{ChromeFlavor, OwnInput, PickedElement, SELECTED_CAPTURE_V1};
use serde::{Deserialize, Deserializer, Serialize, de};

fn deserialize_selected_capture<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<u8>, D::Error> {
    match Option::<u8>::deserialize(deserializer)? {
        None => Ok(None),
        Some(SELECTED_CAPTURE_V1) => Ok(Some(SELECTED_CAPTURE_V1)),
        Some(other) => Err(de::Error::custom(format!(
            "unsupported K2 selectedCapture literal: {other}"
        ))),
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HelloProfile {
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K2Hello {
    pub installation_id: String,
    pub extension_version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build: Option<String>,
    pub flavor: ChromeFlavor,
    pub chrome_version: String,
    pub file_access: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scoped_site_access: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_selected_capture"
    )]
    pub selected_capture: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secret: Option<String>,
    pub profile: HelloProfile,
}

impl K2Hello {
    pub fn supports_selected_capture(&self) -> bool {
        self.selected_capture == Some(SELECTED_CAPTURE_V1)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K2Ask {
    pub request_id: String,
    pub tab_id: u64,
    pub url: String,
    pub title: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub elements: Option<Vec<PickedElement>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub own_input: Option<OwnInput>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K2TabState {
    pub tab_id: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_id: Option<String>,
    pub url: String,
    pub title: String,
    pub active: bool,
    pub focused: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_input_at: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TabReleaseReason {
    Closed,
    Ungrouped,
    CanceledByUser,
    Detached,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FollowUpKind {
    SaveAutomation,
}
