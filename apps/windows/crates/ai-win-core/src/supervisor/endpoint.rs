use serde::Deserialize;
use std::path::PathBuf;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Record {
    pub version: u8,
    pub service_id: String,
    pub protocol_version: String,
    pub epoch: u64,
    pub host: String,
    pub port: u16,
    pub url: String,
    pub pid: u32,
    pub started_at: String,
    pub build_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct TokenFile {
    version: u8,
    service_id: String,
    token: String,
    created_at: String,
}

// Keep credentials out of diagnostic formatting.
impl std::fmt::Debug for Record {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Record")
            .field("pid", &self.pid)
            .field("epoch", &self.epoch)
            .finish_non_exhaustive()
    }
}

pub fn parse(record: &[u8], auth: &[u8]) -> Result<(Record, String, &'static str), &'static str> {
    let record: Record = serde_json::from_slice(record).map_err(|_| "Invalid endpoint record")?;
    let token: TokenFile = serde_json::from_slice(auth).map_err(|_| "Invalid token record")?;
    if record.protocol_version != "1" {
        return Err("Unsupported service protocol");
    }
    if record.version != 1
        || token.version != 1
        || record.service_id != token.service_id
        || !(1..=128).contains(&record.service_id.len())
        || record.pid == 0
        || record.port == 0
        || record.started_at.is_empty()
        || token.created_at.is_empty()
        || !(32..=256).contains(&token.token.len())
        || !token.token.bytes().all(|b| b.is_ascii_graphic())
    {
        return Err("Endpoint identity mismatch");
    }
    let listener_host = listener_host(&record.host, record.port, &record.url)?;
    Ok((record, token.token, listener_host))
}

// Fastify records the requested host separately from the actual bound address in the URL.
// Match exact local authorities, without URL normalization or a DNS lookup.
fn listener_host(host: &str, port: u16, url: &str) -> Result<&'static str, &'static str> {
    let origin = url.strip_suffix('/').unwrap_or(url);
    for (name, authority) in [
        ("127.0.0.1", "127.0.0.1"),
        ("::1", "[::1]"),
        ("localhost", "localhost"),
    ] {
        if (host == name || host == "localhost")
            && (origin == format!("http://{authority}:{port}")
                || (port == 80 && origin == format!("http://{authority}")))
        {
            return Ok(name);
        }
    }
    Err("Invalid loopback service URL")
}

pub fn data_directory(
    override_path: Option<&str>,
    local_app_data: Option<PathBuf>,
    development: bool,
) -> Result<PathBuf, &'static str> {
    let dir = match override_path.map(str::trim).filter(|s| !s.is_empty()) {
        Some(value) => PathBuf::from(value),
        None => local_app_data
            .filter(|dir| !dir.as_os_str().is_empty())
            .ok_or("LOCALAPPDATA is unavailable")?
            .join(if development {
                "AgentService Dev"
            } else {
                "AgentService"
            }),
    };
    if dir.as_os_str().as_encoded_bytes().contains(&0) {
        return Err("Invalid service data directory");
    }
    // Resolve in the shell process before the bundled Node process changes cwd to resources.
    std::path::absolute(dir).map_err(|_| "Could not resolve the service data directory")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn endpoint(host: &str, port: u16, url: &str) -> Result<&'static str, &'static str> {
        let record = json!({"version":1,"protocolVersion":"1","serviceId":"fixture",
            "epoch":1,"startedAt":"now","host":host,"port":port,"url":url,"pid":1});
        let token =
            json!({"version":1,"serviceId":"fixture","createdAt":"now","token":"x".repeat(32)});
        parse(record.to_string().as_bytes(), token.to_string().as_bytes()).map(|(_, _, host)| host)
    }

    #[test]
    fn fastify_localhost_can_publish_its_numeric_listener() {
        for (host, port, url, listener) in [
            ("localhost", 8327, "http://127.0.0.1:8327", "127.0.0.1"),
            ("localhost", 8327, "http://[::1]:8327/", "::1"),
            ("localhost", 80, "http://localhost/", "localhost"),
            ("::1", 80, "http://[::1]", "::1"),
            ("127.0.0.1", 80, "http://127.0.0.1:80/", "127.0.0.1"),
        ] {
            assert_eq!(endpoint(host, port, url), Ok(listener), "{host} {url}");
        }
        for (host, port, url) in [
            ("localhost", 8327, "http://127.0.0.1:8328"),
            ("localhost", 8327, "http://192.0.2.1:8327"),
            ("localhost", 8327, "http://127.1:8327"),
            ("localhost", 8327, "http://user@localhost:8327"),
            ("localhost", 8327, "https://localhost:8327"),
            ("localhost", 8327, "http://localhost:8327/?"),
            ("localhost", 8327, "http://localhost:8327/./"),
            ("localhost", 8327, "http://localhost:8327/#"),
            ("localhost", 80, "http://localhost:080"),
            ("localhost", 0, "http://localhost:0"),
            ("127.0.0.1", 8327, "http://[::1]:8327"),
            ("::1", 8327, "http://localhost:8327"),
            ("[::1]", 8327, "http://[::1]:8327"),
        ] {
            assert!(endpoint(host, port, url).is_err(), "{host} {url}");
        }
    }

    #[test]
    fn relative_service_directory_is_fixed_before_changing_child_cwd() {
        let root = std::env::current_dir().unwrap();
        let expected = root.join("relative profile");
        let data = data_directory(Some(" relative profile "), None, false).unwrap();
        assert_eq!(data, expected);
        assert_eq!(root.join("installation/resources").join(&data), expected);
        let local = root.join("local");
        assert_eq!(
            data_directory(Some("  "), Some(local.clone()), true).unwrap(),
            local.join("AgentService Dev")
        );
        assert_eq!(
            data_directory(None, Some(local.clone()), false).unwrap(),
            local.join("AgentService")
        );
        assert!(data_directory(Some("bad\0name"), Some(local), false).is_err());
        assert!(data_directory(None, None, false).is_err());
    }

    #[test]
    fn binds_token_host_protocol_and_listener() {
        let mut record = json!({"version":1,"protocolVersion":"1","serviceId":"fixture","pid":1,"epoch":2,
            "startedAt":"now","host":"127.0.0.1","port":8765,"url":"http://127.0.0.1:8765"});
        let token =
            json!({"version":1,"serviceId":"fixture","token":"x".repeat(32),"createdAt":"now"})
                .to_string();
        assert!(parse(record.to_string().as_bytes(), token.as_bytes()).is_ok());
        record["url"] = json!("http://localhost:8766");
        assert!(parse(record.to_string().as_bytes(), token.as_bytes()).is_err());
        record["url"] = json!("http://127.0.0.1:8765");
        record["serviceId"] = json!("different");
        assert!(parse(record.to_string().as_bytes(), token.as_bytes()).is_err());
    }
}
