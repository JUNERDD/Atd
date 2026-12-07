use super::dev_rules::LoopbackOrigin;

pub const API: &str = "sandbox; default-src 'none'";

pub const VIEW: &str = concat!(
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; ",
    "img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; ",
    "frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; ",
    "form-action 'none'; frame-ancestors ai-app://renderer; sandbox allow-scripts allow-forms",
);

pub const USER_APP: &str = concat!(
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; ",
    "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; ",
    "frame-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'; ",
    "object-src 'none'; frame-ancestors 'none'",
);

// @vitejs/plugin-react 6.1.1's HTML preamble, also checked by the macOS CSP tests.
const REFRESH_PREAMBLE_HASH: &str = "'sha256-Z2/iFzh9VMlVkEOar1f/oSHWwQk3ve1qk/C2WdsC4Xk='";

pub fn renderer(dev: Option<&LoopbackOrigin>) -> String {
    let (script, connect) = match dev {
        Some(dev) => (
            format!(" {REFRESH_PREAMBLE_HASH}"),
            format!(" {}", dev.websocket()),
        ),
        None => (String::new(), String::new()),
    };

    format!(
        concat!(
            "default-src 'self'; script-src 'self'{script}; style-src 'self' 'unsafe-inline'; ",
            "img-src 'self' data: blob:; font-src 'self'; connect-src 'self'{connect}; ",
            "object-src 'none'; base-uri 'self'; form-action 'self'; frame-src ai-view:; ",
            "frame-ancestors 'none'"
        ),
        script = script,
        connect = connect
    )
}
