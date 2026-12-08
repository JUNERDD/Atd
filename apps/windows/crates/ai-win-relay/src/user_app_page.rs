#[cfg(any(windows, test))]
use ai_win_core::bridge::coding::UserAppMessage;
use serde_json::{Map, Value, json};

/// Builds the `atdApp.theme` payload delivered to user-app and standalone plugin-surface pages.
///
/// Plugin surfaces receive explicit `color-scheme` (`"dark"` or `"light"`, including when the
/// shell follows system appearance) plus the active plugin theme's token map for that appearance.
/// Legacy user apps keep choosing their own scheme and built-in tokens, so they receive empty
/// `scheme` and `tokens` alongside `lang` and `theme`.
pub fn user_app_theme_payload(
    lang: &str,
    dark: bool,
    plugin_surface: bool,
    plugin_theme: &Value,
) -> Value {
    let theme = if dark { "dark" } else { "light" };
    let (scheme, tokens) = if plugin_surface {
        (
            theme,
            plugin_theme
                .get(theme)
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default(),
        )
    } else {
        ("", Map::new())
    };
    json!({
        "lang": lang,
        "theme": theme,
        "scheme": scheme,
        "tokens": tokens,
    })
}

#[cfg(any(windows, test))]
pub(crate) fn valid_user_app_internal(event: &str, payload: &Value) -> bool {
    match event {
        "colorScheme" => matches!(payload.as_str(), Some("light" | "dark")),
        "keyboardIntent" => payload.is_null(),
        "errorCapture" => payload.as_object().is_some_and(|error| {
            error.len() <= 4
                && matches!(
                    error.get("kind").and_then(Value::as_str),
                    Some("error" | "rejection")
                )
                && error
                    .get("message")
                    .and_then(Value::as_str)
                    .is_some_and(|msg| msg.chars().count() <= 1024)
                && error.get("filename").is_none_or(|value| {
                    value
                        .as_str()
                        .is_some_and(|path| path.chars().count() <= 1024)
                })
                && error
                    .get("line")
                    .is_none_or(|value| value.as_u64().is_some())
        }),
        "dragRegions" => {
            let wire = json!({ "type": "post", "method": "window.dragRegions", "params": payload });
            UserAppMessage::decode(&wire.to_string()).is_ok()
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plugin_surfaces_receive_resolved_scheme_and_active_theme_tokens() {
        let active_theme = json!({
            "light": { "primary": "#2563eb", "background": "#ffffff" },
            "dark": { "primary": "#60a5fa", "background": "#0f172a" },
        });

        let dark_plugin = user_app_theme_payload("en", true, true, &active_theme);
        assert_eq!(
            dark_plugin,
            json!({
                "lang": "en",
                "theme": "dark",
                "scheme": "dark",
                "tokens": { "primary": "#60a5fa", "background": "#0f172a" },
            })
        );

        let light_builtin = user_app_theme_payload("zh-CN", false, true, &Value::Null);
        assert_eq!(
            light_builtin,
            json!({
                "lang": "zh-CN",
                "theme": "light",
                "scheme": "light",
                "tokens": {},
            })
        );
    }

    #[test]
    fn legacy_user_apps_never_receive_host_color_scheme_or_plugin_tokens() {
        let active_theme = json!({
            "light": { "primary": "#2563eb", "background": "#ffffff" },
            "dark": { "primary": "#60a5fa", "background": "#0f172a" },
        });

        assert_eq!(
            user_app_theme_payload("en", true, false, &active_theme),
            json!({
                "lang": "en",
                "theme": "dark",
                "scheme": "",
                "tokens": {},
            })
        );
        assert_eq!(
            user_app_theme_payload("zh-CN", false, false, &active_theme),
            json!({
                "lang": "zh-CN",
                "theme": "light",
                "scheme": "",
                "tokens": {},
            })
        );
    }

    #[test]
    fn user_app_internal_validator_admits_null_keyboard_intent_only() {
        assert!(valid_user_app_internal("keyboardIntent", &Value::Null));
        assert!(!valid_user_app_internal("keyboardIntent", &json!({})));
        assert!(!valid_user_app_internal("keyboardIntent", &json!(true)));
        assert!(valid_user_app_internal("colorScheme", &json!("dark")));
        assert!(!valid_user_app_internal("unknown", &Value::Null));
    }

    #[test]
    fn document_boot_scripts_keep_export_default_prefix() {
        assert!(include_str!("webview/user_app.js").starts_with("export default "));
        assert!(include_str!("webview/drag_regions.js").starts_with("export default "));
    }
}
