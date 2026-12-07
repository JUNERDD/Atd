use super::{State, target};
use crate::app::module_windows::Caller;
use ai_win_core::capabilities::surfaces::{
    DocumentToken,
    RendererSurface::{Panel, Settings},
};
use serde_json::{Value, json};
use std::cell::Cell;

#[derive(Default)]
pub(super) struct Permission {
    typing: Cell<Option<(DocumentToken, bool)>>,
}

impl Permission {
    fn ready(state: &State) -> bool {
        // The provider exists only after UI Automation starts on the MTA. Windows has no separate
        // per-app Accessibility grant. Individual external targets still require their own checks.
        target::desktop_ready() && state.worker.ready() && state.toolbar.ready()
    }

    pub(super) fn publish(&self, state: &State) {
        let trusted = Self::ready(state);
        for surface in [Panel, Settings] {
            let _ = state.windows.publish_state(
                surface,
                "accessibility.trust",
                json!({"trusted":trusted}),
            );
        }
    }

    pub(super) fn set_typing(
        &self,
        state: &State,
        caller: &Caller,
        args: &Value,
    ) -> Result<(), String> {
        let panel = caller
            .token
            .filter(|token| token.surface() == Panel && state.windows.admits(caller))
            .ok_or("Typing settings belong to the current task panel.")?;
        let typing = args["typing"].as_bool().ok_or("Invalid typing setting.")?;
        self.typing.set(Some((panel, typing)));
        Ok(())
    }

    pub(super) fn typing_default(&self, panel: DocumentToken) -> bool {
        self.typing.get() == Some((panel, true))
    }

    pub(super) fn clear_panel(&self, panel: DocumentToken) {
        if self.typing.get().is_some_and(|(owner, _)| owner == panel) {
            self.typing.take();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ai_win_core::capabilities::surfaces::SurfaceLifecycle;

    #[test]
    fn a_new_panel_document_starts_without_a_typing_preference() {
        let mut lifecycle = SurfaceLifecycle::default();
        lifecycle.open(Panel, true);
        let old = lifecycle.ready(Panel).unwrap();
        let permission = Permission::default();
        permission.typing.set(Some((old, true)));
        assert!(permission.typing_default(old));
        lifecycle.invalidate(Panel);
        let current = lifecycle.ready(Panel).unwrap();
        permission.clear_panel(old);
        assert!(!permission.typing_default(current));
        assert!(!permission.typing_default(old));
    }
}
