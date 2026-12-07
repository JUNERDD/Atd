use super::readiness::SettingsCheck;
use serde_json::{Value, json};

/// Fresh observations only. Absence, disabled registration, and failed reads have distinct wire states.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Startup {
    Enabled(bool),
    Unknown(&'static str),
}

impl Startup {
    pub fn check(self) -> Value {
        let (status, reason, metrics) = match self {
            Self::Enabled(value) => (
                "pass",
                "observed",
                json!([{"key":"enabled","value":value.to_string()}]),
            ),
            Self::Unknown(reason) => ("skipped", reason, json!([])),
        };
        SettingsCheck::Startup.report(status, reason, metrics, true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn disabled_is_a_successful_observation_and_unknown_omits_the_metric() {
        for enabled in [true, false] {
            let check = Startup::Enabled(enabled).check();
            assert_eq!(check["status"], "pass");
            assert_eq!(check["metrics"][0]["value"], enabled.to_string());
            assert_eq!(check["remediation"]["settingsSection"], "system-startup");
        }
        let check = Startup::Unknown("probe_unavailable").check();
        assert_eq!(check["status"], "skipped");
        assert_eq!(check["metrics"], json!([]));
    }
}
