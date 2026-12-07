use crate::{
    DriverAck, DriverCancelRequest, DriverCaptureRequest, DriverCaptureResult, DriverFailure,
    DriverHello, DriverHelloRequest, DriverPerformRequest, DriverPerformResult,
    DriverPrepareRequest, DriverPrepareResult, DriverProbeRequest, DriverProbeResult,
    DriverReleaseRequest, DriverSnapshotRequest, DriverSnapshotResult, DriverTarget,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", content = "payload", rename_all = "camelCase")]
pub enum DriverRequest {
    Hello(DriverHelloRequest),
    Probe(DriverProbeRequest),
    Prepare(DriverPrepareRequest),
    Release(DriverReleaseRequest),
    Snapshot(DriverSnapshotRequest),
    Perform(DriverPerformRequest),
    Capture(DriverCaptureRequest),
    Cancel(DriverCancelRequest),
}

impl DriverRequest {
    pub fn target(&self) -> Option<DriverTarget> {
        match self {
            Self::Hello(_) | Self::Cancel(_) => None,
            Self::Probe(r) => Some(r.target),
            Self::Prepare(r) => Some(r.target),
            Self::Release(r) => Some(r.target),
            Self::Snapshot(r) => Some(r.target),
            Self::Perform(r) => Some(r.target),
            Self::Capture(r) => Some(r.target),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DriverRequestFrame {
    pub id: i64,
    pub request: DriverRequest,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", content = "payload", rename_all = "camelCase")]
pub enum DriverResult {
    Hello(DriverHello),
    Probe(DriverProbeResult),
    Prepare(DriverPrepareResult),
    Release(DriverAck),
    Snapshot(DriverSnapshotResult),
    Perform(DriverPerformResult),
    Capture(DriverCaptureResult),
    Cancel(DriverAck),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DriverResponseFrame {
    pub id: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<DriverResult>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub failure: Option<DriverFailure>,
}

impl DriverResponseFrame {
    pub fn new(id: i64, outcome: Result<DriverResult, DriverFailure>) -> Self {
        match outcome {
            Ok(result) => Self {
                id,
                result: Some(result),
                failure: None,
            },
            Err(failure) => Self {
                id,
                result: None,
                failure: Some(failure),
            },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", content = "payload", rename_all = "camelCase")]
pub enum DriverEvent {
    Ready(DriverHello),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum DriverOutgoing {
    Response { response: DriverResponseFrame },
    Event { event: DriverEvent },
}
