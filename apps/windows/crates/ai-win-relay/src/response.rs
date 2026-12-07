use ai_win_core::relay::headers::{Headers, api_response};
use serde_json::json;
use tokio::fs::File;

#[derive(Debug)]
pub(crate) enum Body {
    Empty,
    Bytes(Vec<u8>),
    File(File),
    Upstream(reqwest::Response),
}

#[derive(Debug)]
pub(crate) struct Response {
    pub status: u16,
    pub headers: Headers,
    pub body: Body,
    pub authenticated: bool,
}

impl Response {
    pub fn error(status: u16) -> Self {
        let (code, message) = match status {
            400 => ("bad_request", "The request could not be read."),
            403 => ("forbidden", "The desktop relay refused this request."),
            404 => ("not_found", "This document or file is unavailable."),
            405 => ("bad_request", "This request method is not allowed."),
            413 => ("payload_too_large", "The request exceeded its size limit."),
            503 => ("service_not_running", "The agent service is unavailable."),
            _ => ("upstream_failed", "Could not reach the upstream server."),
        };
        Self::failure(status, code, message)
    }

    pub fn unavailable(reason: crate::ServiceUnavailable) -> Self {
        let (code, summary, _) = reason.descriptor();
        Self::failure(503, code, summary)
    }

    fn failure(status: u16, code: &str, message: &str) -> Self {
        let mut headers = api_response(&Headers::new());
        headers.insert(
            "content-type".into(),
            "application/json; charset=utf-8".into(),
        );
        let payload = json!({ "error": { "code": code, "message": message } });
        Self {
            status,
            headers,
            body: Body::Bytes(payload.to_string().into_bytes()),
            authenticated: false,
        }
    }

    pub fn without_body(mut self) -> Self {
        self.body = Body::Empty;
        self
    }
}
