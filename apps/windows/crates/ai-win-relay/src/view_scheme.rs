use ai_win_core::relay::{
    csp,
    headers::{Headers, api_response},
    path::{NormalizedPath, RawUrl, encode_segment},
};

use crate::request_gate::{valid_runtime_id, valid_surface};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ViewDocument {
    View(String),
    Plugin(String),
}

impl ViewDocument {
    pub fn parse(uri: &str) -> Option<Self> {
        if let Ok(url) = RawUrl::parse(uri, "ai-view://view") {
            let path = NormalizedPath::parse(url.path).ok()?;
            let (task, call, suffix) = match path.segments() {
                [task, call] => (task, call, ""),
                [task, call, widget] if widget == "widget" => (task, call, "/widget"),
                _ => return None,
            };
            if task.len() > 128
                || !task
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
                || call.chars().count() > 256
                || call.chars().any(char::is_control)
            {
                return None;
            }
            return Some(Self::View(format!(
                "/v1/tasks/{task}/views/{}{suffix}",
                encode_segment(call),
            )));
        }

        let url = RawUrl::parse(uri, "ai-view://plugin").ok()?;
        if url.path.contains('%') {
            return None;
        }
        let path = NormalizedPath::parse(url.path).ok()?;
        let [id, revision, surface] = path.segments() else {
            return None;
        };
        if !valid_runtime_id(id)
            || !(16..=64).contains(&revision.len())
            || !revision
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            || !valid_surface(surface)
        {
            return None;
        }
        Some(Self::Plugin(format!(
            "/v1/plugins/{id}/revisions/{revision}/surfaces/{surface}/document"
        )))
    }

    pub fn service_path(&self) -> &str {
        match self {
            Self::View(path) | Self::Plugin(path) => path,
        }
    }
}

pub(crate) fn view_headers(status: u16, service: &Headers) -> Headers {
    if (200..=299).contains(&status) {
        return Headers::from([
            ("content-type".into(), "text/html; charset=utf-8".into()),
            ("cache-control".into(), "no-store".into()),
            ("x-content-type-options".into(), "nosniff".into()),
            ("content-security-policy".into(), csp::VIEW.into()),
        ]);
    }

    let mut headers = api_response(service);
    if headers.get("content-type").is_none_or(|kind| {
        kind.split(';').next().is_none_or(|mime| {
            !matches!(
                mime.trim().to_ascii_lowercase().as_str(),
                "text/plain" | "application/json" | "application/problem+json"
            )
        })
    }) {
        headers.insert("content-type".into(), "text/plain; charset=utf-8".into());
    }
    headers
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_non_document_routes_and_encoded_plugin_surface_components() {
        assert_eq!(
            ViewDocument::parse("ai-view://view/task/call%3A1/widget")
                .unwrap()
                .service_path(),
            "/v1/tasks/task/views/call%3A1/widget",
        );
        assert!(ViewDocument::parse("ai-view://view/task/call/unknown").is_none());
        assert!(ViewDocument::parse("ai-view://plugin/a/1234567890abcdef/%73urface").is_none());
    }

    #[test]
    fn errors_cannot_carry_document_headers() {
        let headers = Headers::from([("content-type".into(), "Text/HTML; charset=utf-8".into())]);
        for status in [302, 404, 409, 413, 503] {
            let denied = view_headers(status, &headers);
            assert_eq!(denied["content-security-policy"], csp::API);
            assert_eq!(denied["x-content-type-options"], "nosniff");
            assert_eq!(denied["content-type"], "text/plain; charset=utf-8");
        }
        assert_eq!(
            view_headers(200, &headers)["content-security-policy"],
            csp::VIEW
        );
    }
}
