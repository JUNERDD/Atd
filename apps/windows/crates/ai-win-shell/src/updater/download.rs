use super::delta::{Failure, interrupted_transport, unavailable_status};
use super::policy::{ARCH, Asset, LIMIT};
use serde::Deserialize;
use std::{
    fs::File,
    io::{Read, Write},
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

pub struct Download {
    http: ureq::Agent,
    cancelled: Arc<AtomicBool>,
}
#[derive(Deserialize)]
struct Feed {
    #[serde(rename = "Assets")]
    assets: Vec<Asset>,
}

impl Download {
    pub fn new(cancelled: Arc<AtomicBool>) -> Self {
        let config = ureq::Agent::config_builder()
            .max_redirects(0)
            .timeout_global(Some(Duration::from_secs(300)))
            .timeout_connect(Some(Duration::from_secs(10)))
            .timeout_recv_body(Some(Duration::from_secs(20)))
            .build();
        Self {
            http: config.into(),
            cancelled,
        }
    }
    pub fn running(&self) -> Result<(), String> {
        if self.cancelled.load(Ordering::Acquire) {
            Err("Update cancelled.".into())
        } else {
            Ok(())
        }
    }
    fn read(
        &self,
        name: &str,
        limit: u64,
        mut out: impl Write,
        mut progress: impl FnMut(u64),
    ) -> Result<u64, Failure> {
        self.running()?;
        let channel = if env!("ATD_APP_VERSION").contains("-rc.") {
            "rc/"
        } else {
            ""
        };
        let url = match option_env!("ATD_WINDOWS_REHEARSAL_MIRROR_ID") {
            Some(id) => format!(
                "https://rehearsal-downloads.atd.best/rehearsal/{id}/windows/win-{ARCH}/{name}"
            ),
            None => format!("https://downloads.atd.best/{channel}windows/win-{ARCH}/{name}"),
        };
        let response = self.http.get(&url).call().map_err(|e| {
            let retryable = match &e {
                ureq::Error::StatusCode(code) => unavailable_status(*code),
                ureq::Error::Timeout(_)
                | ureq::Error::HostNotFound
                | ureq::Error::ConnectionFailed => true,
                ureq::Error::Io(e) => interrupted_transport(e.kind()),
                _ => false,
            };
            let detail = format!("Cannot retrieve {name}: {e}");
            if retryable {
                Failure::Unavailable(detail)
            } else {
                Failure::Rejected(detail)
            }
        })?;
        if response.status().as_u16() != 200 {
            return Err(format!("Unexpected HTTP status for {name}: {}", response.status()).into());
        }
        let mut reader = response.into_body().into_reader();
        let mut buf = [0; 65536];
        let mut total = 0;
        loop {
            self.running()?;
            let n = reader.read(&mut buf).map_err(|e| {
                if interrupted_transport(e.kind()) {
                    Failure::Unavailable(e.to_string())
                } else {
                    Failure::Rejected(e.to_string())
                }
            })?;
            if n == 0 {
                break;
            }
            total += n as u64;
            if total > limit {
                return Err(format!("Release object exceeds its limit: {name}").into());
            }
            out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            progress(total);
        }
        Ok(total)
    }
    pub fn feed(&self) -> Result<Vec<Asset>, String> {
        let mut bytes = Vec::new();
        self.read(
            &format!("releases.win-{ARCH}.json"),
            128 * 1024,
            &mut bytes,
            |_| {},
        )?;
        let f: Feed =
            serde_json::from_slice(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes))
                .map_err(|e| e.to_string())?;
        if f.assets.len() > 64 {
            return Err("Update feed has too many releases.".into());
        }
        let mut names = std::collections::HashSet::new();
        for a in &f.assets {
            a.check()?;
            if !names.insert(&a.file_name) {
                return Err("Duplicate update feed asset.".into());
            }
        }
        Ok(f.assets)
    }
    pub fn evidence(&self, dir: &Path, asset: &Asset) -> Result<(), Failure> {
        for (ext, limit) in [("cat", 1024 * 1024), ("trust.json", 128 * 1024)] {
            let name = asset.sidecar(ext);
            let out = File::create_new(dir.join(&name)).map_err(|e| e.to_string())?;
            self.read(&name, limit, out, |_| {})?;
        }
        Ok(())
    }
    pub fn asset(
        &self,
        dir: &Path,
        asset: &Asset,
        progress: impl FnMut(u64),
    ) -> Result<(), Failure> {
        let out = File::create_new(dir.join(&asset.file_name)).map_err(|e| e.to_string())?;
        let size = self.read(&asset.file_name, asset.size.min(LIMIT - 1), out, progress)?;
        if size != asset.size {
            return Err("Incomplete update download.".into());
        }
        Ok(())
    }
}
