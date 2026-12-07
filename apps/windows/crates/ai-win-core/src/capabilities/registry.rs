use crate::bridge::generated::{native, shell_modules::MODULES};
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub const BUILT_IN_OPERATIONS: &[&str] = &[
    "files.pick",
    "files.import",
    "files.save",
    "clipboard.read",
    "clipboard.write",
    "links.open",
];

// These routes are dispatched before extensions in App, Host and the transport. Claiming one
// would register an unreachable handler.
const HOST_CALLS: &[&str] = &[
    "app.about",
    "app.startup",
    "app.state",
    "window.show",
    "window.hide",
    "window.setPinned",
    "window.setPlacement",
    "settings.open",
    "settings.close",
    "onboarding.open",
    "onboarding.close",
    "onboarding.settle",
    "view.open",
    "userApp.open",
    "userApp.close",
    "userApp.clearData",
    "pluginSurface.open",
    "pluginSurface.close",
    "diagnostics.restartService",
    "diagnostics.shellReport",
    "diagnostics.previewBundle",
    "diagnostics.exportBundle",
    "clipboard.read",
    "clipboard.write",
    "share.text",
    "speech.speak",
    "speech.stop",
    "link.open",
    "approval.request",
    "artifact",
    "files.pick",
    "files.pickFolder",
    "files.save",
];
const HOST_POSTS: &[&str] = &[
    "bridge.ready",
    "window.dragRegions",
    "appearance.set",
    "pluginTheme.set",
    "language.set",
    "socket.open",
    "socket.send",
    "socket.close",
    "onboarding.surface",
    "task.shown",
    "update.check",
    "update.install",
    "update.releaseNotesShown",
    "update.dismissReleaseNotes",
];

#[derive(Debug, Default)]
pub struct Registry {
    calls: BTreeMap<&'static str, usize>,
    posts: BTreeMap<&'static str, usize>,
    operations: BTreeMap<&'static str, usize>,
}

impl Registry {
    pub fn register(
        &mut self,
        index: usize,
        calls: &[&'static str],
        posts: &[&'static str],
        operations: &[&'static str],
    ) -> Result<(), String> {
        let known = |key: &str, call: bool| {
            let table = if call { native::CALLS } else { native::POSTS };
            table
                .iter()
                .flat_map(|chunk| chunk.iter())
                .any(|(name, _)| *name == key)
        };
        validate(calls, &self.calls, |k| {
            known(k, true) && !HOST_CALLS.contains(&k)
        })?;
        validate(posts, &self.posts, |k| {
            known(k, false) && !HOST_POSTS.contains(&k)
        })?;
        validate(operations, &self.operations, |k| {
            !BUILT_IN_OPERATIONS.contains(&k) && MODULES.iter().any(|(_, ops)| ops.contains(&k))
        })?;
        self.calls.extend(calls.iter().map(|&k| (k, index)));
        self.posts.extend(posts.iter().map(|&k| (k, index)));
        self.operations
            .extend(operations.iter().map(|&k| (k, index)));
        Ok(())
    }

    pub fn call(&self, key: &str) -> Option<usize> {
        self.calls.get(key).copied()
    }
    pub fn post(&self, key: &str) -> Option<usize> {
        self.posts.get(key).copied()
    }
    pub fn operation(&self, key: &str) -> Option<usize> {
        self.operations.get(key).copied()
    }

    pub fn declarations(&self) -> Value {
        let declarations: Vec<_> = MODULES
            .iter()
            .filter_map(|(id, ops)| {
                let served: Vec<_> = ops
                    .iter()
                    .filter(|op| {
                        BUILT_IN_OPERATIONS.contains(op) || self.operations.contains_key(**op)
                    })
                    .collect();
                (!served.is_empty()).then(|| json!({"module":id,"ops":served}))
            })
            .collect();
        json!(declarations)
    }
}

fn validate(
    keys: &[&str],
    current: &BTreeMap<&str, usize>,
    known: impl Fn(&str) -> bool,
) -> Result<(), String> {
    for (i, &key) in keys.iter().enumerate() {
        if !known(key) || current.contains_key(key) || keys[..i].contains(&key) {
            return Err(format!(
                "Unknown, reserved or duplicate shell handler: {key}"
            ));
        }
    }
    Ok(())
}

/// A top-level renderer's native role is assigned by the shell when it creates the HWND.
pub fn permits_module_source(
    name: &str,
    surface: Option<super::surfaces::RendererSurface>,
) -> bool {
    use super::surfaces::RendererSurface::{Onboarding, Panel, Settings};
    match name {
        "onboarding.selection" => surface == Some(Onboarding),
        "task.shown"
        | "toolbar.set"
        | "miniPanel.setCommands"
        | "statusItems.set"
        | "commandOptions.set"
        | "commandProgress.show"
        | "commandProgress.hide"
        | "text.writeFocused"
        | "recording.answer"
        | "captureText.progress"
        | "screenshotToolbar.set"
        | "shortcuts.set"
        | "panelModal.setAvailable"
        | "panelBackground.set"
        | "typing.set"
        | "glowEffects.set"
        | "resultMarkdown.set"
        | "screenshotPreferences.set" => surface == Some(Panel),
        "userApp.pinDrag" => matches!(surface, Some(Panel | Settings)),
        _ => surface.is_some(),
    }
}

pub fn needs_visible_panel(consumer: &Value, op: &str) -> bool {
    consumer["kind"] == "task" && matches!(op, "selection.read" | "clipboard.read")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn module_messages_are_bound_to_their_native_surface() {
        use crate::capabilities::surfaces::RendererSurface::{Onboarding, Panel, Settings};
        assert!(permits_module_source(
            "onboarding.selection",
            Some(Onboarding)
        ));
        for role in [Some(Panel), Some(Settings), None] {
            assert!(!permits_module_source("onboarding.selection", role));
        }
        for name in [
            "commandProgress.show",
            "commandProgress.hide",
            "text.writeFocused",
            "recording.answer",
            "captureText.progress",
        ] {
            assert!(permits_module_source(name, Some(Panel)));
            for other in [Some(Settings), Some(Onboarding), None] {
                assert!(!permits_module_source(name, other));
            }
        }
        assert!(permits_module_source("task.shown", Some(Panel)));
        assert!(!permits_module_source("task.shown", Some(Onboarding)));
        assert!(permits_module_source("userApp.pinDrag", Some(Settings)));
        assert!(!permits_module_source("userApp.pinDrag", Some(Onboarding)));
    }

    #[test]
    fn declarations_match_only_available_handlers() {
        let mut registry = Registry::default();
        let absent = registry.declarations();
        assert!(
            absent
                .as_array()
                .unwrap()
                .iter()
                .all(|v| v["module"] != "selection")
        );
        registry
            .register(4, &["toolbar.set"], &[], &["selection.read"])
            .unwrap();
        assert_eq!(registry.operation("selection.read"), Some(4));
        assert_eq!(registry.call("toolbar.set"), Some(4));
        assert!(
            registry
                .declarations()
                .as_array()
                .unwrap()
                .contains(&json!({"module":"selection","ops":["selection.read"]}))
        );
        assert!(registry.register(5, &["toolbar.set"], &[], &[]).is_err());
        assert!(registry.register(5, &[], &[], &["files.save"]).is_err());
        assert!(registry.register(5, &["not.registered"], &[], &[]).is_err());
        assert!(registry.register(5, &["app.about"], &[], &[]).is_err());
        for reserved_post in [
            "update.check",
            "update.install",
            "update.releaseNotesShown",
            "update.dismissReleaseNotes",
        ] {
            assert!(
                registry.register(5, &[], &[reserved_post], &[]).is_err(),
                "{reserved_post}"
            );
        }
    }
    #[test]
    fn hidden_task_reads_require_visible_panel() {
        let task = json!({"kind":"task"});
        for op in ["clipboard.read", "selection.read"] {
            assert!(needs_visible_panel(&task, op));
            assert!(!needs_visible_panel(&json!({"kind":"userApp"}), op));
        }
        assert!(!needs_visible_panel(&task, "clipboard.write"));
    }
}
