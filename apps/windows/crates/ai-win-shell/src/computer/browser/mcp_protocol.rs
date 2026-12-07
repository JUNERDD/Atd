use serde_json::Value;
use std::io::{self, BufRead, Read};

const MAX_LINE: u64 = 24 * 1024 * 1024;
pub(super) const INIT_PROTOCOL: &str = "2025-06-18";
const WORKER_VERSION: &str = "0.6.0";
pub(super) const PLAYWRIGHT_VERSION: &str = "1.65.1";
const TOOLS: [&str; 17] = [
    "list_pages",
    "observe",
    "fill",
    "press",
    "scroll",
    "wait",
    "navigate",
    "key",
    "select",
    "upload",
    "cancel",
    "preview_start",
    "preview_read",
    "preview_stop",
    "page_focus",
    "open_page",
    "restore_windows",
];

pub(super) fn read_line(reader: &mut impl BufRead) -> io::Result<Value> {
    let mut line = Vec::new();
    reader.take(MAX_LINE + 1).read_until(b'\n', &mut line)?;
    if line.last() != Some(&b'\n') || line.len() as u64 > MAX_LINE {
        return Err(io::Error::other("Invalid browser worker response frame"));
    }
    serde_json::from_slice(&line).map_err(io::Error::other)
}

pub(super) fn valid_initial_response(value: &Value) -> bool {
    value["protocolVersion"] == INIT_PROTOCOL
        && value["capabilities"]["tools"].is_object()
        && value["serverInfo"]["name"] == "atd-computer-browser-worker"
        && value["serverInfo"]["version"] == WORKER_VERSION
}

pub(super) fn valid_capabilities(value: &Value) -> bool {
    value["worker"] == WORKER_VERSION
        && value["playwrightCore"] == PLAYWRIGHT_VERSION
        && value["tools"].as_array().is_some_and(|tools| {
            tools.len() == TOOLS.len() + 1
                && tools.iter().any(|name| name == "downloads")
                && TOOLS
                    .iter()
                    .all(|tool| tools.iter().any(|name| name == tool))
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn negotiated_version_and_tools_are_exact() {
        let initialize = json!({
            "protocolVersion":INIT_PROTOCOL,"capabilities":{"tools":{}},
            "serverInfo":{"name":"atd-computer-browser-worker","version":WORKER_VERSION}
        });
        assert!(valid_initial_response(&initialize));
        let mut advertised: Vec<_> = TOOLS.into();
        advertised.push("downloads");
        let mut report =
            json!({"worker":WORKER_VERSION,"playwrightCore":PLAYWRIGHT_VERSION,"tools":advertised});
        assert!(valid_capabilities(&report));
        report["tools"][0] = json!("Runtime.evaluate");
        assert!(!valid_capabilities(&report));
    }

    #[test]
    fn only_complete_json_lines_are_valid_mcp_output() {
        let mut input = b"{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}\r\n".as_slice();
        assert_eq!(read_line(&mut input).unwrap()["id"], 1);
        assert!(read_line(&mut b"{}".as_slice()).is_err());
        assert!(read_line(&mut b"log\n".as_slice()).is_err());
    }
}
