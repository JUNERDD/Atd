use serde_json::{Value, json};

pub(super) enum SettingsCheck {
    Microphone,
    OcrLanguages,
    Startup,
}

impl SettingsCheck {
    pub(super) fn report(
        self,
        status: &str,
        reason: &str,
        metrics: Value,
        offer_settings: bool,
    ) -> Value {
        let (id, layer, section) = match self {
            Self::Microphone => (
                "windows.microphone",
                "permissions_and_keychain",
                "system-microphone",
            ),
            Self::OcrLanguages => (
                "windows.ocr_languages",
                "shell_and_toolchain",
                "system-language",
            ),
            Self::Startup => ("windows.startup", "install_and_bundle", "system-startup"),
        };
        let mut report = json!({
            "id": id,
            "layer": layer,
            "status": status,
            "reasonCode": reason,
            "durationMs": 0,
            "metrics": metrics,
        });
        if offer_settings {
            report["remediation"] = json!({
                "remediationCode": "open_windows_settings",
                "action": "open_settings_section",
                "settingsSection": section,
            });
        }
        report
    }
}

pub fn microphone_check(allowed: Option<bool>) -> Value {
    let (status, reason) = match allowed {
        Some(true) => ("pass", "available"),
        Some(false) => ("warn", "unavailable"),
        None => ("skipped", "probe_unavailable"),
    };
    SettingsCheck::Microphone.report(status, reason, json!([]), allowed != Some(true))
}

#[derive(Clone, Copy, Debug)]
pub enum OcrLanguages {
    PackageIdentityMissing,
    PackageIdentityUnknown,
    RecognizerCount(u32),
    ProbeFailed,
}

impl OcrLanguages {
    pub fn check(self) -> Value {
        let offer_settings = matches!(self, Self::RecognizerCount(0));
        let (status, reason, metrics) = match self {
            Self::PackageIdentityMissing => ("warn", "package_identity_missing", json!([])),
            Self::PackageIdentityUnknown => ("skipped", "package_identity_unknown", json!([])),
            Self::RecognizerCount(0) => ("warn", "language_pack_missing", json!([])),
            Self::RecognizerCount(n) => (
                "pass",
                "available",
                json!([{"key": "languageCount", "value": n.to_string()}]),
            ),
            Self::ProbeFailed => ("fail", "language_probe_failed", json!([])),
        };
        SettingsCheck::OcrLanguages.report(status, reason, metrics, offer_settings)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{bridge::coding, diagnostics::startup::Startup};

    #[test]
    fn shell_report_accepts_actual_readiness_remediations() {
        let report = json!({
            "capturedAt": "2026-12-07T00:00:00Z",
            "appVersion": "1.0",
            "buildNumber": "1",
            "isDevelopment": true,
            "serviceState": "running",
            "serviceFailureCode": null,
            "serviceFailureSummary": null,
            "checks": [
                microphone_check(Some(false)),
                OcrLanguages::RecognizerCount(0).check(),
                Startup::Unknown("probe_unavailable").check(),
            ],
            "rings": [],
        });
        let wire = coding::result(1, "diagnostics.shellReport", report).unwrap();
        for (check, (id, section, status, reason)) in
            wire["value"]["checks"].as_array().unwrap().iter().zip([
                (
                    "windows.microphone",
                    "system-microphone",
                    "warn",
                    "unavailable",
                ),
                (
                    "windows.ocr_languages",
                    "system-language",
                    "warn",
                    "language_pack_missing",
                ),
                (
                    "windows.startup",
                    "system-startup",
                    "skipped",
                    "probe_unavailable",
                ),
            ])
        {
            assert_eq!(check["id"], id);
            assert_eq!(check["status"], status);
            assert_eq!(check["reasonCode"], reason);
            assert_eq!(
                check["remediation"],
                json!({
                    "remediationCode": "open_windows_settings",
                    "action": "open_settings_section",
                    "settingsSection": section,
                }),
            );
        }
    }

    #[test]
    fn unknown_and_unavailable_ocr_observations_do_not_report_success() {
        for (observation, status, reason) in [
            (
                OcrLanguages::PackageIdentityMissing,
                "warn",
                "package_identity_missing",
            ),
            (
                OcrLanguages::PackageIdentityUnknown,
                "skipped",
                "package_identity_unknown",
            ),
            (OcrLanguages::ProbeFailed, "fail", "language_probe_failed"),
        ] {
            let check = observation.check();
            assert_eq!(check["status"], status);
            assert_eq!(check["reasonCode"], reason);
            assert_eq!(check["metrics"], json!([]));
            assert!(check.get("remediation").is_none());
        }

        let check = OcrLanguages::RecognizerCount(2).check();
        assert_eq!(check["status"], "pass");
        assert_eq!(
            check["metrics"],
            json!([{"key": "languageCount", "value": "2"}])
        );
        assert!(check.get("remediation").is_none());
    }

    #[test]
    fn microphone_settings_remain_available_only_when_access_is_unconfirmed_or_denied() {
        let unknown = microphone_check(None);
        assert_eq!(unknown["status"], "skipped");
        assert_eq!(
            unknown["remediation"]["settingsSection"],
            "system-microphone"
        );

        let allowed = microphone_check(Some(true));
        assert_eq!(allowed["status"], "pass");
        assert!(allowed.get("remediation").is_none());
    }
}
