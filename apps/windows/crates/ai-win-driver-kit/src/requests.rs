use crate::{DriverPrimitive, DriverRoute, DriverTarget};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverHelloRequest {
    pub client_protocol_version: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DriverProbeRequest {
    pub target: DriverTarget,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverPrepareRequest {
    pub target: DriverTarget,
    pub enable_web_accessibility: bool,
    pub occlusion_keep_alive: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DriverReleaseRequest {
    pub target: DriverTarget,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverSnapshotRequest {
    pub target: DriverTarget,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_elements: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_depth: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverPerformRequest {
    pub target: DriverTarget,
    pub primitive: DriverPrimitive,
    pub route_allow: Vec<DriverRoute>,
    pub deadline_milliseconds: f64,
    pub user_typed_within_guard: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverCaptureRequest {
    pub target: DriverTarget,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_long_edge: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverCancelRequest {
    pub cancel_id: i64,
}
