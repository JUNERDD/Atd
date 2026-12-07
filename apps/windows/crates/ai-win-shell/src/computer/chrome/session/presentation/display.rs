use crate::capabilities::client::{Service, decode};
use ai_win_chrome_host::k2::{ChromeLanguage, ChromePrefs};
use ai_win_core::localization::Locale;
use ai_win_relay::Endpoint;
use reqwest::Method;
use serde_json::Value;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct Display {
    pub(super) language: Locale,
    pub(super) glow: bool,
}

impl Display {
    pub(super) fn read(api: &Service, endpoint: &Endpoint, system: Locale) -> Option<Self> {
        let response = api
            .request(endpoint, Method::GET, "/v1/settings", None)
            .ok()?;
        Self::from_settings(&decode(response).ok()?, system)
    }

    fn from_settings(response: &Value, system: Locale) -> Option<Self> {
        let settings = response.get("settings")?;
        let language = match settings.get("language")? {
            Value::Null => system,
            other => Locale::from_renderer_language(other.as_str()?)?,
        };
        Some(Self {
            language,
            glow: settings.get("glowEffects")?.as_bool()?,
        })
    }

    pub(super) fn wire(self) -> ChromePrefs {
        ChromePrefs {
            language: match self.language {
                Locale::English => ChromeLanguage::En,
                Locale::SimplifiedChinese => ChromeLanguage::ZhCn,
            },
            glow_effects: self.glow,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn prefs_follow_service_settings_and_resolve_null_against_windows() {
        let settings = |language: Value, glow: bool| {
            json!({"settings":{
            "language":language,"glowEffects":glow,"unrelated":"private"}})
        };
        for (language, system, expected, glow) in [
            (json!("en"), Locale::SimplifiedChinese, "en", false),
            (json!("zh-CN"), Locale::English, "zh-CN", false),
            (Value::Null, Locale::SimplifiedChinese, "zh-CN", true),
        ] {
            let prefs = Display::from_settings(&settings(language, glow), system).unwrap();
            assert_eq!(
                serde_json::to_value(prefs.wire()).unwrap(),
                json!({"language":expected,"glowEffects":glow})
            );
        }
        assert!(
            Display::from_settings(&json!({"settings":{"glowEffects":false}}), Locale::English)
                .is_none()
        );
        assert!(Display::from_settings(&settings(json!("other"), true), Locale::English).is_none());
    }
}

#[cfg(test)]
#[path = "display_service_test.rs"]
mod service_test;
