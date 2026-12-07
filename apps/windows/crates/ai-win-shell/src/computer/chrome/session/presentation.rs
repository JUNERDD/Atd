mod preferences;
pub(super) use preferences::Preferences;

use super::{Channel, Inner, Profile, Store, hello};
use crate::capabilities::shell_modules::ServiceConnectionChange;
use serde_json::{Value, json};
use std::process::Command;

impl Channel {
    pub fn reveal_folder(&self) -> Result<(), String> {
        let state = self.inner.lock().unwrap();
        let path = state
            .folder
            .path()
            .ok_or("The browser extension folder is unavailable")?;
        let explorer = std::env::var_os("SystemRoot")
            .map(std::path::PathBuf::from)
            .ok_or("Windows Explorer is unavailable")?
            .join("explorer.exe");
        Command::new(explorer)
            .arg(path)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    pub fn connection_changed(&self, change: ServiceConnectionChange) {
        let mut state = self.inner.lock().unwrap();
        for (install, profile) in &state.profiles {
            let _ = profile.tx.try_send(self.welcome(install, profile, &state));
        }
        self.connection_asks(&mut state, change);
    }

    pub fn ready(&self) -> bool {
        let state = self.inner.lock().unwrap();
        state.profiles.values().any(|profile| {
            profile.paired && profile.capture_supported && state.permits_pairing(profile)
        })
    }

    pub fn state(&self) -> Value {
        let state = self.inner.lock().unwrap();
        let connections: Vec<_> = state.store.as_ref().into_iter().flat_map(Store::entries)
            .take(32).map(|(id, record)| {
                let profile = state.profiles.get(id).filter(|p| p.paired && state.permits_pairing(p));
                let outdated = profile.is_some_and(|p| state.folder.build.as_ref()
                    .is_some_and(|expected| p.build.as_ref() != Some(expected)));
                json!({"installationId":id,"label":record.browser,"browser":record.browser,
                    "connected":profile.is_some(),"lastSeenAt":record.last_seen,"sites":0,"outdated":outdated})
            }).collect();
        json!({"hostManifest":state.hosts.0,"browsers":state.hosts.1,
            "extensionIds":{"expected":hello::EXTENSION_ID},"extensionFolder":state.folder.state(),
            "connections":connections})
    }

    pub(super) fn welcome(&self, install: &str, profile: &Profile, state: &Inner) -> Value {
        let app_version = env!("ATD_APP_VERSION");
        let mut value = json!({"v":1,"t":"welcome","paired":profile.paired,
            "installationId":install,"browser":profile.browser,"appVersion":app_version,
            "prefs":self.preferences.lock().unwrap().wire(),"sites":[],
            "hostState":if self.relay.endpoint().is_some() {"ready"} else {"serviceUnavailable"}});
        if let Some(build) = &state.folder.build {
            value["extensionBuild"] = json!(build);
        }
        value
    }
}

pub fn unavailable() -> Value {
    json!({"hostManifest":"failed","browsers":[],"extensionIds":{"expected":hello::EXTENSION_ID},
        "extensionFolder":{"status":"unbundled"},"connections":[]})
}
