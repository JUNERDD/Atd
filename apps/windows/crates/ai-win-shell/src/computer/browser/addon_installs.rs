use super::{
    attestation::{self, Payload},
    paths::{clean_local, fixed_root, same_path},
};
use crate::capabilities::client::{Service, decode};
use reqwest::Method;
use serde_json::Value;
use std::path::{Path, PathBuf};

pub(super) struct Install {
    pub node: PathBuf,
    pub worker: PathBuf,
    pub stamp: String,
    pub payload: Payload,
}

pub(super) fn node_path() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|_| "The Atd executable path is unavailable")?;
    let install = exe.parent().ok_or("The Atd install is unavailable")?;
    let (root, _lock) = fixed_root(install).map_err(|_| "The Atd install is unavailable")?;
    Ok(root.join("resources/node/node.exe"))
}

/// Only use the active install the authenticated service has resolved against its release lock.
pub(super) fn installed(api: &Service, data: &Path) -> Result<Install, String> {
    let endpoint = api.endpoint()?;
    let response = decode(api.request(&endpoint, Method::GET, "/v1/addons", None)?)?;
    let item = browser_install(&response).ok_or("The computer-browser add-on is unavailable")?;
    let stamp = item["sha256"]
        .as_str()
        .filter(|hash| {
            hash.len() == 64
                && hash
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
        .ok_or("The browser add-on signature identity is invalid")?;
    let (real_data, _data_lock) =
        fixed_root(data).map_err(|_| "The data directory is unavailable")?;
    let expected_root = real_data
        .join("addons")
        .join("computer-browser")
        .join(&stamp[..16]);
    let reported = item["root"]
        .as_str()
        .map(Path::new)
        .ok_or("The add-on root is missing")?;
    if !clean_local(reported)
        || !same_path(
            reported,
            &data.join("addons/computer-browser").join(&stamp[..16]),
        )
    {
        return Err("The browser add-on install is outside its directory".into());
    }
    let (root, _root_lock) = fixed_root(reported).map_err(|_| "The add-on root is unavailable")?;
    if !same_path(&root, &expected_root) {
        return Err("The browser add-on path is redirected".into());
    }
    let reported_worker = item["entries"]["worker"]
        .as_str()
        .map(Path::new)
        .ok_or("The browser add-on entry is missing")?;
    if !clean_local(reported_worker) {
        return Err("The browser add-on entry is invalid".into());
    }
    let rel_worker = reported_worker
        .strip_prefix(reported)
        .map_err(|_| "The worker is outside its install")?;
    if rel_worker != Path::new("worker.mjs") {
        return Err("The browser worker has an unexpected entry path".into());
    }
    let worker = root.join(rel_worker);
    let node = node_path()?;
    let version = item["version"]
        .as_str()
        .ok_or("The installed browser worker version is missing")?;
    let payload = attestation::verify(&root, &node, version, stamp)?;
    Ok(Install {
        node,
        worker,
        stamp: stamp.into(),
        payload,
    })
}

fn browser_install(value: &Value) -> Option<&Value> {
    let mut matches = value["addons"]
        .as_array()?
        .iter()
        .filter(|item| item["id"] == "computer-browser");
    let item = matches.next()?;
    (matches.next().is_none() && item["available"] == true && item["phase"] != "removing")
        .then(|| &item["installed"])
        .filter(|install| install.is_object())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn accepts_only_one_active_install_from_service() {
        let item = json!({"id":"computer-browser","available":true,"phase":"idle","installed":{"root":"fixture"}});
        assert!(browser_install(&json!({"addons":[item.clone()]})).is_some());
        assert!(browser_install(&json!({"addons":[item.clone(), item.clone()]})).is_none());
        let mut removed = item;
        removed["phase"] = json!("removing");
        assert!(browser_install(&json!({"addons":[removed]})).is_none());
    }
}
