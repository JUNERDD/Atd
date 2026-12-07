use serde::{Deserialize, Serialize};

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DriverRoute {
    AxAction,
    AxText,
    AxMenu,
    AxScroll,
    Pointer,
    Scroll,
    Keys,
    Text,
    Drag,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverKeyScopeReport {
    pub used: bool,
    pub confirmed: bool,
    pub returned: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_window_restored: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverFrontmostCheck {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frontmost_pid_before: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frontmost_pid_after: Option<u32>,
    pub target_raised: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverReceipt {
    pub route: DriverRoute,
    pub dispatched: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key_scope: Option<DriverKeyScopeReport>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frontmost: Option<DriverFrontmostCheck>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elapsed_milliseconds: Option<f64>,
}
