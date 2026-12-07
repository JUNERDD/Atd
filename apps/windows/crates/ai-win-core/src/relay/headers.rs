use std::collections::BTreeMap;

pub type Headers = BTreeMap<String, String>;
pub const RELAY_MARKER: &str = "x-ai-relay";
pub const EPOCH: &str = "x-relay-epoch";
pub const EPOCH_CURRENT: &str = "x-relay-epoch-current";

const REQUEST: &[&str] = &["content-type", "accept", "range"];
const APP_REQUEST: &[&str] = &["content-type", "accept"];
const RESPONSE: &[&str] = &[
    "content-type",
    "content-length",
    "content-disposition",
    "content-range",
    "accept-ranges",
    "cache-control",
    "retry-after",
];

pub fn request_is_marked(method: &str, headers: &Headers) -> bool {
    matches!(method, "GET" | "HEAD") || headers.get(RELAY_MARKER).is_some_and(|value| value == "1")
}

pub fn upstream_headers(page: &Headers, token: &str, epoch: Option<u64>) -> Headers {
    let mut output = copy(
        page,
        if epoch.is_some() {
            REQUEST
        } else {
            APP_REQUEST
        },
    );
    output.insert("authorization".into(), format!("Bearer {token}"));
    if let Some(epoch) = epoch {
        output.insert(EPOCH.into(), epoch.to_string());
    }
    output
}

pub fn api_response(upstream: &Headers) -> Headers {
    let mut output = copy(upstream, RESPONSE);
    if upstream
        .get("content-encoding")
        .is_some_and(|encoding| !encoding.eq_ignore_ascii_case("identity"))
    {
        output.remove("content-length");
    }
    output
        .entry("cache-control".into())
        .or_insert_with(|| "no-store".into());
    output.insert(
        "content-security-policy".into(),
        crate::relay::csp::API.into(),
    );
    output.insert("x-content-type-options".into(), "nosniff".into());
    output
}

fn copy(source: &Headers, allowed: &[&str]) -> Headers {
    allowed
        .iter()
        .filter_map(|&name| {
            source
                .get(name)
                .map(|value| (name.to_owned(), value.clone()))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reinjects_control_headers_and_drops_untrusted_values() {
        let headers = Headers::from([
            ("authorization".into(), "page-value".into()),
            ("cookie".into(), "ignored".into()),
            ("range".into(), "bytes=0-1".into()),
        ]);
        assert!(!request_is_marked("POST", &headers));
        assert!(request_is_marked("GET", &headers));
        let upstream = upstream_headers(&headers, "service", Some(11));
        assert_eq!(upstream["authorization"], "Bearer service");
        assert_eq!(upstream["range"], "bytes=0-1");
        assert_eq!(upstream[EPOCH], "11");
        assert!(!upstream.contains_key("cookie"));
        assert!(!upstream_headers(&headers, "service", None).contains_key("range"));
    }

    #[test]
    fn refuses_response_cookie_redirect_and_incorrect_length() {
        let headers = Headers::from([
            ("location".into(), "https://example.org".into()),
            ("set-cookie".into(), "a=b".into()),
            ("content-length".into(), "20".into()),
            ("content-encoding".into(), "gzip".into()),
        ]);
        let response = api_response(&headers);
        assert_eq!(response.len(), 3);
        assert_eq!(response["x-content-type-options"], "nosniff");
    }
}
