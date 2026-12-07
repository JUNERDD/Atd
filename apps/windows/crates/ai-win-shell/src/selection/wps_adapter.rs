use super::{
    worker::Request,
    wps_sample::{Sample, parse_sample},
};
use crate::capabilities::client::Service;
use ai_win_relay::RelayState;
use reqwest::Method;
use std::{
    io::Read,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const SAMPLE_TIMEOUT: Duration = Duration::from_millis(150);
const SAMPLE_BYTES: u64 = 8192;

pub(super) struct Wps {
    service: Service,
}

impl Wps {
    pub(super) fn open(relay: Arc<RelayState>) -> Option<Self> {
        Some(Self {
            service: Service::new(relay).ok()?,
        })
    }

    pub(super) fn is_spreadsheet(request: &Request) -> bool {
        request
            .target
            .identity
            .app_name()
            .is_some_and(|app| app.eq_ignore_ascii_case("et"))
    }

    /// The caller first validates UIA's explicitly non-password focused element. This route
    /// opens no add-in and reads no text. The service matches each response to its own one-shot
    /// request ID before marking it sampled. Older and cached events have no authority.
    pub(super) fn observe(&self, request: &Request, since: u64) -> Option<Sample> {
        request.live().ok()?;
        let endpoint = self.service.endpoint().ok()?;
        let remaining = request.remaining().min(SAMPLE_TIMEOUT);
        if remaining.is_zero() {
            return None;
        }
        let path = format!("/v1/integrations/wps-selection?since={since}");
        let response = self
            .service
            .request_with_timeout(&endpoint, Method::GET, &path, None, remaining)
            .ok()?;
        if !response.status().is_success() {
            return None;
        }
        let mut data = Vec::new();
        response
            .take(SAMPLE_BYTES + 1)
            .read_to_end(&mut data)
            .ok()?;
        if data.len() as u64 > SAMPLE_BYTES
            || !endpoint.owner_is_current()
            || self.service.endpoint().as_ref() != Ok(&endpoint)
        {
            return None;
        }
        request.live().ok()?;
        let json = serde_json::from_slice(&data).ok()?;
        let window = request.target.identity.wps_window_handle()?;
        parse_sample(&json, window, since, unix_millis()?)
    }
}

pub(super) fn unix_millis() -> Option<u64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_millis()
        .try_into()
        .ok()
}
