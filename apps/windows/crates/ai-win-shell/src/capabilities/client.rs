use ai_win_relay::{Endpoint, RelayState};
use reqwest::{
    Method,
    blocking::{Client, Response},
};
use serde_json::{Value, json};
use std::{
    io::Read,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

#[derive(Clone)]
pub struct Service {
    relay: Arc<RelayState>,
    http: Client,
}

impl Service {
    pub fn new(relay: Arc<RelayState>) -> Result<Self, String> {
        let http = Client::builder()
            .timeout(Duration::from_secs(10))
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self { relay, http })
    }
    pub fn endpoint(&self) -> Result<Endpoint, String> {
        self.relay
            .endpoint()
            .ok_or("The service is unavailable".into())
    }
    pub fn request(
        &self,
        ep: &Endpoint,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Response, String> {
        self.send_request(ep, method, path, body, None, None)
    }
    pub fn request_with_timeout(
        &self,
        ep: &Endpoint,
        method: Method,
        path: &str,
        body: Option<&Value>,
        timeout: Duration,
    ) -> Result<Response, String> {
        self.send_request(ep, method, path, body, None, Some(timeout))
    }
    pub fn request_at_epoch(
        &self,
        ep: &Endpoint,
        method: Method,
        path: &str,
        body: Option<&Value>,
        epoch: Option<u64>,
    ) -> Result<Response, String> {
        self.send_request(ep, method, path, body, epoch, None)
    }
    fn send_request(
        &self,
        ep: &Endpoint,
        method: Method,
        path: &str,
        body: Option<&Value>,
        epoch: Option<u64>,
        timeout: Option<Duration>,
    ) -> Result<Response, String> {
        let url = format!("{}{path}", ep.base_url().trim_end_matches('/'));
        let mut request = self.http.request(method, url).bearer_auth(ep.token());
        if let Some(timeout) = timeout {
            request = request.timeout(timeout);
        }
        if let Some(epoch) = epoch {
            // The endpoint equality check binds the supplied generation to the one the
            // native supervisor authenticated, including service restarts on a reused port.
            if Endpoint::new(ep.base_url(), ep.token(), ep.service_id(), epoch)? != *ep {
                return Err("Service generation changed".into());
            }
            request = request.header("x-relay-epoch", epoch);
        }
        if let Some(value) = body {
            request = request.json(value);
        }
        if !ep.owner_is_current() || self.endpoint().as_ref() != Ok(ep) {
            return Err("Service listener identity changed".into());
        }
        let res = request
            .send()
            .map_err(|_| "The local service did not answer")?;
        if !ep.owner_is_current()
            || self.endpoint().as_ref() != Ok(ep)
            || res
                .headers()
                .get("x-service-id")
                .is_none_or(|v| v != ep.service_id())
            || res
                .headers()
                .get("x-protocol-version")
                .is_none_or(|v| v != "1")
        {
            return Err("Service identity changed".into());
        }
        Ok(res)
    }
    fn import(
        &self,
        ep: Option<&Endpoint>,
        paths: &[PathBuf],
        folders: bool,
    ) -> Result<Value, String> {
        if paths.is_empty() {
            return Ok(if folders {
                json!({"registered":[],"failures":[]})
            } else {
                json!({"imported":[],"failures":[]})
            });
        }
        if paths.len() > 10 || paths.iter().any(|p| !p.is_absolute()) {
            return Err("Select up to ten absolute paths".into());
        }
        let route = if folders {
            "/v1/folders/register"
        } else {
            "/v1/resources/import"
        };
        let current;
        let ep = match ep {
            Some(pinned) => pinned,
            None => {
                current = self.endpoint()?;
                &current
            }
        };
        let res = self.request(ep, Method::POST, route, Some(&json!({"paths":paths})))?;
        decode(res)
    }

    pub fn imported(&self, paths: &[PathBuf], broker: bool) -> Result<Value, String> {
        self.imported_at(None, paths, broker)
    }

    pub(crate) fn imported_at(
        &self,
        ep: Option<&Endpoint>,
        paths: &[PathBuf],
        broker: bool,
    ) -> Result<Value, String> {
        let body = self.import(ep, paths, false)?;
        let files: Vec<_> = items(&body, "imported")?.iter().map(|row| {
            let file=&row["resource"];
            if broker {
                json!({"resourceId":file["id"],"name":file["name"],"size":file["size"],"mime":file["mime"]})
            } else {
                json!({"id":file["id"],"name":file["name"],"size":file["size"],"type":file["mime"]})
            }
        }).collect();
        let failures: Vec<_> = items(&body, "failures")?
            .iter()
            .map(|f| {
                if broker {
                    json!({"name":basename(f),"message":f["message"]})
                } else {
                    json!({"name":basename(f),"reason":f["reason"]})
                }
            })
            .collect();
        Ok(if broker {
            json!({"files":files,"failures":failures})
        } else {
            json!({"resources":files,"failures":failures})
        })
    }

    pub fn folders(&self, paths: &[PathBuf]) -> Result<Value, String> {
        self.folders_at(None, paths)
    }

    pub(crate) fn folders_at(
        &self,
        ep: Option<&Endpoint>,
        paths: &[PathBuf],
    ) -> Result<Value, String> {
        let data = self.import(ep, paths, true)?;
        Ok(
            json!({"folders":items(&data,"registered")?.iter().map(|r|&r["folder"]).collect::<Vec<_>>(),
            "failures":items(&data,"failures")?.iter().map(|r|json!({"name":basename(r),"reason":r["reason"]})).collect::<Vec<_>>()}),
        )
    }

    pub fn import_drop(&self, ep: &Endpoint, paths: &[PathBuf]) -> Result<Value, String> {
        let (dirs, files): (Vec<_>, Vec<_>) = paths.iter().cloned().partition(|p| p.is_dir());
        let mut failures:Vec<_>=dirs.iter().skip(10).chain(files.iter().skip(10)).map(|p|json!({"name":p.file_name().unwrap_or_default().to_string_lossy(),"reason":"tooMany"})).collect();
        let mut resolved = json!({"resources":[],"folders":[]});
        for (key, group) in [("resources", files), ("folders", dirs)] {
            let batch = &group[..group.len().min(10)];
            let result = if key == "resources" {
                self.imported_at(Some(ep), batch, false)
            } else {
                self.folders_at(Some(ep), batch)
            };
            match result{
                Ok(data)=>{
                    resolved[key]=data[key].clone();
                    failures.extend(items(&data,"failures")?.iter().cloned());
                }
                Err(_)=>failures.extend(batch.iter().map(|p|json!({"name":p.file_name().unwrap_or_default().to_string_lossy(),"reason":"failed"}))),
            }
        }
        resolved["failures"] = json!(failures);
        Ok(resolved)
    }
}

fn basename(v: &Value) -> String {
    Path::new(v["path"].as_str().unwrap_or(""))
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}
fn items<'a>(v: &'a Value, key: &str) -> Result<&'a Vec<Value>, String> {
    v[key].as_array().ok_or("Invalid service response".into())
}
pub fn decode(res: Response) -> Result<Value, String> {
    if !res.status().is_success() {
        return Err(format!(
            "The local service returned {}",
            res.status().as_u16()
        ));
    }
    serde_json::from_reader(res.take(1024 * 1024)).map_err(|_| "Invalid service response".into())
}
pub fn string<'a>(v: &'a Value, key: &str) -> Result<&'a str, String> {
    v[key].as_str().ok_or_else(|| format!("Missing {key}"))
}
