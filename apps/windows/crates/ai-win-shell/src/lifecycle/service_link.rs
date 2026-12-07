use super::{
    listener,
    process::{Process, fixed_member},
};
use ai_win_core::supervisor::endpoint::{self, Record};
use ai_win_relay::Endpoint;
use reqwest::blocking::Client;
use serde_json::Value;
use std::{fs::File, io::Read, path::Path, sync::Arc, time::Duration};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

pub(super) fn read_limit(path: &Path, limit: u64) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    File::open(path)
        .and_then(|f| f.take(limit + 1).read_to_end(&mut bytes))
        .map_err(|_| "Service discovery file is unavailable")?;
    if bytes.len() as u64 > limit {
        return Err("Oversized service discovery file".into());
    }
    Ok(bytes)
}

pub(super) fn load(dir: &Path) -> Result<(Record, String, &'static str), String> {
    let record = read_limit(&dir.join("endpoint.json"), 16384)?;
    let auth = read_limit(&dir.join("auth/token"), 2048)?;
    endpoint::parse(&record, &auth).map_err(str::to_owned)
}

pub(super) fn recorded_owner_alive(dir: &Path) -> bool {
    let Ok(bytes) = read_limit(&dir.join("endpoint.json"), 16384) else {
        return false;
    };
    let Ok(record) = serde_json::from_slice::<Record>(&bytes) else {
        return false;
    };
    Process::existing(record.pid).is_ok_and(|process| {
        process.alive()
            && process
                .created()
                .ok()
                .and_then(|created| predates_service_start(created, &record.started_at))
                != Some(false)
    })
}

fn predates_service_start(created: u64, reported: &str) -> Option<bool> {
    const UNIX_EPOCH_FILETIME: i128 = 116_444_736_000_000_000;
    let reported = OffsetDateTime::parse(reported, &Rfc3339).ok()?;
    let created_ms = (i128::from(created) - UNIX_EPOCH_FILETIME).div_euclid(10_000);
    Some(created_ms <= reported.unix_timestamp_nanos().div_euclid(1_000_000))
}

pub(super) fn client() -> Result<Client, String> {
    Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(2))
        .build()
        .map_err(|e| e.to_string())
}

fn authenticated(client: &Client, record: &Record, endpoint: &Endpoint) -> bool {
    if !endpoint.owner_is_current() {
        return false;
    }
    let Ok(response) = client
        .get(format!(
            "{}/v1/status",
            endpoint.base_url().trim_end_matches('/')
        ))
        .bearer_auth(endpoint.token())
        .send()
    else {
        return false;
    };
    if !response.status().is_success() || !endpoint.owner_is_current() {
        return false;
    }
    let value: Option<Value> = serde_json::from_reader(response.take(512 * 1024)).ok();
    value.is_some_and(|value| {
        value.pointer("/service/serviceId").and_then(Value::as_str) == Some(&record.service_id)
            && value.pointer("/service/startedAt").and_then(Value::as_str)
                == Some(&record.started_at)
    })
}

pub(super) fn verified(
    dir: &Path,
    http: &Client,
    install: Option<&Path>,
    child: Option<&Process>,
) -> Result<(Arc<Process>, Endpoint), String> {
    let (record, token, listener_host) = load(dir)?;
    if child.is_some_and(|c| c.pid != record.pid || !c.alive()) {
        return Err("Waiting for the new service endpoint".into());
    }
    let p = Process::existing(record.pid).map_err(|_| "The recorded process has exited")?;
    if !p.alive() {
        return Err("The recorded process is not running".into());
    }
    let created = p
        .created()
        .map_err(|_| "The recorded process creation time is unavailable")?;
    if predates_service_start(created, &record.started_at) != Some(true) {
        return Err("The recorded process was created after this service endpoint".into());
    }
    if let Some(child) = child
        && child.created().ok() != Some(created)
    {
        return Err("The recorded process does not match the supervised service".into());
    }
    if let Some(install) = install {
        let image = fixed_member(install, Path::new("resources/node/node.exe"))
            .map_err(|_| "The bundled node.exe is unavailable at the expected path")?;
        let build_path = fixed_member(
            install,
            Path::new("resources/agent-service/build-info.json"),
        )
        .map_err(|_| "The service build information is unavailable at the expected path")?;
        let info: Value = serde_json::from_slice(&read_limit(&build_path, 4096)?)
            .map_err(|_| "Invalid service build information")?;
        let expected = info
            .get("buildId")
            .and_then(Value::as_str)
            .filter(|v| !v.is_empty());
        if expected.is_none()
            || info["version"] != 1
            || record.build_id.as_deref() != expected
            || p.image().ok().as_ref() != Some(&image)
        {
            return Err("The running service belongs to another installation".into());
        }
    }
    let address = listener::verified_address(listener_host, record.port, record.pid)
        .map_err(|_| "The recorded service does not own its TCP listener")?;
    let p = Arc::new(p);
    let owner = Arc::clone(&p);
    // Pin the literal loopback address selected from the kernel table. A later DNS lookup could
    // pick a different address for localhost than the one whose listener we checked.
    let ep = Endpoint::new(
        &format!("http://{address}"),
        &token,
        &record.service_id,
        record.epoch,
    )?
    .with_owner_check(Arc::new(move || {
        owner.alive() && listener::owns(address, owner.pid).unwrap_or(false)
    }));
    if !authenticated(http, &record, &ep) {
        return Err("Service identity check failed".into());
    }
    Ok((p, ep))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_a_reused_pid_created_after_the_persisted_endpoint_timestamp() {
        let reported = "1970-01-01T00:00:01.120Z";
        let within_reported_millisecond = 116_444_736_011_209_999;
        assert_eq!(
            predates_service_start(within_reported_millisecond, reported),
            Some(true)
        );
        assert_eq!(
            predates_service_start(within_reported_millisecond + 1, reported),
            Some(false)
        );
        assert_eq!(
            predates_service_start(within_reported_millisecond, "invalid"),
            None
        );
    }
}
