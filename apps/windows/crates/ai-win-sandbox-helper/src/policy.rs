use std::{collections::BTreeMap, ffi::OsStr, io, path::PathBuf};

use serde::Deserialize;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Mode {
    Appcontainer,
    JobOnly,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Network {
    Denied,
    Internet,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Policy {
    #[cfg(windows)]
    pub runtime: Option<RuntimePaths>,
    pub mode: Mode,
    pub read_roots: Vec<PathBuf>,
    pub write_roots: Vec<PathBuf>,
    pub network: Network,
    pub max_processes: u32,
    pub low_priority: bool,
    pub env: BTreeMap<String, String>,
    pub argv: Vec<String>,
    pub cwd: PathBuf,
}

impl Policy {
    pub fn parse(json: &[u8]) -> io::Result<Self> {
        let policy: Self = serde_json::from_slice(json)?;
        let Some(executable) = policy.argv.first() else {
            return Err(invalid("argv must start with an absolute .exe path"));
        };
        if !PathBuf::from(executable)
            .extension()
            .and_then(OsStr::to_str)
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
            || policy.argv.iter().any(|arg| arg.contains('\0'))
        {
            return Err(invalid(
                "argv must start with an absolute .exe path and contain no NULs",
            ));
        }
        match policy.mode {
            Mode::Appcontainer if policy.max_processes != 1 => {
                return Err(invalid("AppContainer requires maxProcesses: 1"));
            }
            Mode::JobOnly
                if !policy.read_roots.is_empty()
                    || !policy.write_roots.is_empty()
                    || policy.network == Network::Denied =>
            {
                return Err(invalid(
                    "job-only mode cannot enforce path or network policies",
                ));
            }
            _ => {}
        }
        let mut keys = std::collections::HashSet::new();
        for (name, value) in &policy.env {
            let upper = name.to_ascii_uppercase();
            if !name.is_ascii()
                || name.is_empty()
                || name.contains(['=', '\0'])
                || value.contains('\0')
                || !keys.insert(upper.clone())
                || upper.starts_with("NODE_CHANNEL_")
                || upper.starts_with("ATD_SANDBOX_")
                || upper == "ATD_WINDOWS_SANDBOX_BROKER"
            {
                return Err(invalid("invalid, reserved, or duplicate environment key"));
            }
        }
        if !policy
            .env
            .iter()
            .any(|(name, value)| name.eq_ignore_ascii_case("SystemRoot") && !value.is_empty())
        {
            return Err(invalid("SystemRoot is required"));
        }
        #[cfg(windows)]
        if !std::path::Path::new(executable).is_absolute()
            || !policy.cwd.is_absolute()
            || policy
                .read_roots
                .iter()
                .chain(&policy.write_roots)
                .any(|root| !root.is_absolute())
        {
            return Err(invalid("argv[0], cwd and sandbox roots must be absolute"));
        }
        Ok(policy)
    }
}

#[cfg(windows)]
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct RuntimePaths {
    pub code: RuntimePath,
    pub entry: RuntimePath,
    pub data: RuntimePath,
}

#[cfg(windows)]
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct RuntimePath {
    pub path: PathBuf,
    pub identities: Vec<Option<(u32, String)>>,
}

pub(crate) fn invalid(message: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture() -> serde_json::Value {
        json!({
            "mode": "appcontainer", "readRoots": ["C:\\code"], "writeRoots": ["C:\\data"],
            "network": "denied", "maxProcesses": 1, "lowPriority": true,
            "env": {"SystemRoot": "C:\\Windows"}, "argv": ["C:\\node.exe", "main.mjs"],
            "cwd": "C:\\data"
        })
    }

    #[test]
    fn reads_the_app_kit_policy_contract() {
        let policy = Policy::parse(&fixture().to_string().into_bytes()).unwrap();
        assert_eq!(policy.mode, Mode::Appcontainer);
        assert_eq!(policy.network, Network::Denied);
        assert!(policy.low_priority);
        assert_eq!(policy.max_processes, 1);
        assert_eq!(policy.argv[1], "main.mjs");
        assert_eq!(policy.cwd, PathBuf::from(r"C:\data"));
    }

    #[test]
    fn refuses_silent_downgrade_and_collision_with_ipc() {
        for (key, value) in [
            ("mode", json!("job-only")),
            ("maxProcesses", json!(2)),
            ("env", json!({"SystemRoot":"x","NODE_CHANNEL_FD":"3"})),
            ("env", json!({"SystemRoot":"x","SYSTEMROOT":"y"})),
            ("argv", json!(["cmd.cmd"])),
        ] {
            let mut policy = fixture();
            policy[key] = value;
            assert!(
                Policy::parse(policy.to_string().as_bytes()).is_err(),
                "{key}"
            );
        }
    }
}
