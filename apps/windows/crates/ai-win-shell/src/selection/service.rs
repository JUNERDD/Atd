mod pending;
pub(super) use pending::Read;
use serde_json::Value;

fn approved(active: impl Fn() -> bool, prompt: impl FnOnce() -> bool) -> bool {
    active() && prompt() && active()
}

#[derive(Debug, PartialEq, Eq)]
enum Consent<'a> {
    Task,
    Prompt(&'a str),
}

impl<'a> Consent<'a> {
    fn for_caller(consumer: &'a Value) -> Option<Self> {
        let id =
            |field: &str| {
                consumer[field].as_str().filter(|text| {
                    !text.is_empty() && text.len() <= 128 && text.chars().all(|unit| {
                        !unit.is_control()
                            && !matches!(unit, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
                    })
                })
            };
        match consumer["kind"].as_str()? {
            // The authenticated task broker requires per-invocation sensitive-read consent.
            "task" if id("taskId").is_some() && id("runId").is_some() => Some(Self::Task),
            "renderer" => Some(Self::Prompt("Atd")),
            "plugin-surface" if id("surfaceId").is_some() => id("pluginId").map(Self::Prompt),
            "plugin-runtime" => id("pluginId").map(Self::Prompt),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Consent, approved};
    use ai_win_core::capabilities::registry::needs_visible_panel;
    use serde_json::json;
    use std::cell::Cell;

    #[test]
    fn only_authenticated_task_shape_can_reuse_broker_consent() {
        assert_eq!(
            Consent::for_caller(&json!({"kind":"task","taskId":"task","runId":"run"})),
            Some(Consent::Task)
        );
        assert!(Consent::for_caller(&json!({"kind":"task","taskId":"task"})).is_none());
        assert!(Consent::for_caller(&json!({"kind":"unknown"})).is_none());
        assert_eq!(
            Consent::for_caller(&json!({"kind":"renderer"})),
            Some(Consent::Prompt("Atd"))
        );
        assert_eq!(
            Consent::for_caller(&json!({"kind":"plugin-runtime","pluginId":"example"})),
            Some(Consent::Prompt("example"))
        );
        assert_eq!(
            Consent::for_caller(
                &json!({"kind":"plugin-surface","pluginId":"example","surfaceId":"here"})
            ),
            Some(Consent::Prompt("example"))
        );
        assert!(
            Consent::for_caller(&json!({"kind":"plugin-runtime","pluginId":"mask\u{202e}name"}))
                .is_none()
        );
        assert!(
            Consent::for_caller(&json!({"kind":"plugin-surface","pluginId":"example"})).is_none()
        );
    }
    #[test]
    fn only_task_selection_requires_visible_panel_and_cancellation_wins_over_native_yes() {
        assert!(needs_visible_panel(
            &json!({"kind":"task"}),
            "selection.read"
        ));
        for kind in ["renderer", "plugin-runtime", "plugin-surface"] {
            assert!(!needs_visible_panel(
                &json!({"kind":kind}),
                "selection.read"
            ));
        }
        let active = Cell::new(true);
        assert!(approved(|| active.get(), || true));
        assert!(!approved(|| active.get(), || false));
        assert!(!approved(
            || active.get(),
            || {
                active.set(false);
                true
            }
        ));
        assert!(!approved(
            || active.get(),
            || panic!("revoked invocation opened a dialog")
        ));
    }
}
