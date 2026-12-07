use serde_json::Value;
use std::collections::HashSet;

pub(super) const MAX_FILE: u64 = 512 * 1024 * 1024;

pub(super) fn manifest_files<'a>(value: &'a Value, version: &str) -> Option<&'a Vec<Value>> {
    let arch = if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        "x64"
    };
    let files = value["files"]
        .as_array()
        .filter(|files| !files.is_empty() && files.len() <= 2000)?;
    if value["schemaVersion"] != 1
        || value["id"] != "computer-browser"
        || value["version"] != version
        || value["arch"] != arch
        || value["platform"] != "win32"
        || value["entries"].as_object()?.len() != 1
        || value["entries"]["worker"] != "worker.mjs"
        || !value["executables"].as_array()?.is_empty()
    {
        return None;
    }
    let mut names = HashSet::new();
    let mut total = 0u64;
    for entry in files {
        let name = entry["path"].as_str().filter(|name| relative_asset(name))?;
        if !names.insert(name.to_ascii_lowercase())
            || !entry["sha256"].as_str().is_some_and(valid_hash)
        {
            return None;
        }
        total = total.checked_add(entry["size"].as_u64()?)?;
    }
    (total <= MAX_FILE
        && names.contains("worker.mjs")
        && names.contains("node_modules/playwright-core/package.json"))
    .then_some(files)
}

pub(super) fn valid_hash(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn relative_asset(path: &str) -> bool {
    if path.is_empty() || path.len() > 512 || path == "addon.json" {
        return false;
    }
    path.split('/').all(|part| {
        !part.is_empty()
            && !matches!(part, "." | "..")
            && !part.ends_with('.')
            && part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.@+".contains(&b))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn manifest_limits_payload_to_unique_local_hash_bound_files() {
        let version = "fixture";
        let sum = "0".repeat(64);
        let arch = if cfg!(target_arch = "aarch64") {
            "arm64"
        } else {
            "x64"
        };
        let mut manifest = json!({"schemaVersion":1,"id":"computer-browser","version":version,
            "arch":arch,"platform":"win32","entries":{"worker":"worker.mjs"},"executables":[],
            "files":[{"path":"worker.mjs","sha256":sum,"size":30},
                     {"path":"node_modules/playwright-core/package.json","sha256":sum,"size":12}]});
        assert!(manifest_files(&manifest, version).is_some());
        assert!(manifest_files(&manifest, "changed-version").is_none());
        manifest["files"][1]["path"] = json!("Worker.mjs");
        assert!(manifest_files(&manifest, version).is_none());
        for escape in [
            "../worker.mjs",
            "a/../worker.mjs",
            "C:/worker.mjs",
            "a:/worker.mjs",
            "a\\worker.mjs",
            "/worker.mjs",
        ] {
            assert!(!relative_asset(escape));
        }
    }
}
