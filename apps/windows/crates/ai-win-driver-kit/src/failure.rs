use crate::DriverFrontmostCheck;
use serde::{Deserialize, Serialize};

pub const SESSION_LOCKED_MESSAGE: &str = "Session is locked or disconnected";
pub const SECURE_DESKTOP_MESSAGE: &str = "Input desktop is unavailable or secure";
pub const SESSION_REVOKED_MESSAGE: &str = "Session or input desktop became unavailable";
pub const UIPI_MESSAGE: &str =
    "Target is outside the current user session or crosses the UIPI integrity boundary";

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DriverRefusalCode {
    NoRoute,
    PointerToolkit,
    OpaqueSurface,
    TextUnavailable,
    KeyUnavailable,
    MenuUnavailable,
    SecureInput,
    DragAndDrop,
    Hover,
    Minimized,
    OffSpace,
    FullScreen,
    UserTyping,
    CapabilityUnavailable,
    StaleElement,
    TargetGone,
    Cancelled,
    BadRequest,
    InternalError,
}

/// Optional Windows diagnostics when a failed operation entered its foreground scope.
/// Swift v2 ignores this field and keeps the same failure and dispatch semantics.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverForegroundFailure {
    pub frontmost: DriverFrontmostCheck,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_window_restored: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pointer_moved: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverFailure {
    pub code: DriverRefusalCode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    pub may_have_dispatched: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub foreground: Option<DriverForegroundFailure>,
}

impl DriverFailure {
    pub fn new(code: DriverRefusalCode, message: &'static str) -> Self {
        Self {
            code,
            message: Some(message.into()),
            may_have_dispatched: false,
            foreground: None,
        }
    }

    pub fn dispatched(mut self, dispatched: bool) -> Self {
        self.may_have_dispatched |= dispatched;
        self
    }
}
