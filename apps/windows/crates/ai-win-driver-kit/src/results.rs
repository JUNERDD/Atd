use crate::{DriverReceipt, DriverRect, DriverTarget};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverElement {
    pub index: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_index: Option<usize>,
    pub role: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subrole: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub identifier: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    pub value_truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub focused: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offscreen: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frame: Option<DriverRect>,
    pub actions: Vec<String>,
    pub settable_attributes: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverSnapshotResult {
    pub snapshot_id: String,
    pub target: DriverTarget,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window_title: Option<String>,
    pub elements: Vec<DriverElement>,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub degraded_reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DriverPerformResult {
    pub receipt: DriverReceipt,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverCaptureResult {
    pub jpeg_base64: String,
    pub pixel_width: u32,
    pub pixel_height: u32,
    pub scale_factor: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverPrepareResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub web_accessibility: Option<DriverWebAccessibilityOutcome>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub occlusion_keep_alive: Option<DriverKeepAliveOutcome>,
}

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DriverWebAccessibilityOutcome {
    WebArea,
    NoWebArea,
    Refused,
}

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DriverKeepAliveOutcome {
    Pinned,
    Covered,
    Failed,
    Unavailable,
}

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DriverAck {
    pub ok: bool,
}
