use crate::DriverRoute;
use serde::{Deserialize, Serialize};

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DriverToolkit {
    AppKit,
    #[serde(rename = "swiftUI")]
    SwiftUi,
    Catalyst,
    Chromium,
    Electron,
    Cef,
    WebKit,
    Qt,
    Java,
    Flutter,
    Opaque,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverCapability {
    pub name: String,
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverHello {
    pub protocol_version: u32,
    pub generation: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attributed_bundle_id: Option<String>,
    pub capabilities: Vec<DriverCapability>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverWindowPlacement {
    pub minimized: bool,
    pub on_active_space: bool,
    pub full_screen: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub space_known: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverProbeResult {
    pub toolkit: DriverToolkit,
    pub placement: DriverWindowPlacement,
    pub web_accessibility: bool,
    pub routes: Vec<DriverRoute>,
}
