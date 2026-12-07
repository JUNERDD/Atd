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

pub fn parse(record: &[u8], auth: &[u8]) -> Result<(Record, String), &'static str> {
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
    let authority = match record.host.as_str() {
        "127.0.0.1" | "localhost" => record.host.as_str(),
        "::1" | "[::1]" => "[::1]",
        _ => return Err("Service requires loopback"),
    };
    if record.url != format!("http://{authority}:{}", record.port) {
        return Err("Invalid service URL");
    }
    Ok((record, token.token))
}

pub fn data_directory(
    override_path: Option<&str>,
    local_app_data: Option<PathBuf>,
    development: bool,
) -> Result<PathBuf, &'static str> {
    if let Some(value) = override_path.map(str::trim).filter(|s| !s.is_empty()) {
        return Ok(value.into());
    }
    Ok(local_app_data
        .ok_or("LOCALAPPDATA is unavailable")?
        .join(if development {
            "AgentService Dev"
        } else {
            "AgentService"
        }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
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
