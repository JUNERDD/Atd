use super::{DocumentToken, RendererSurface, SurfaceLifecycle, SurfaceRole, replayable_event};
use crate::bridge::coding;
use serde_json::Value;
use std::collections::BTreeMap;

/// Fixed renderer state survives a reload or a closed Settings window. Only validated, changed
/// values are emitted, and each new document replays only the state for its own target.
#[derive(Debug, Default)]
pub struct SurfaceStates {
    surfaces: BTreeMap<RendererSurface, BTreeMap<String, Value>>,
    dynamic: BTreeMap<String, Value>,
}

impl SurfaceStates {
    pub fn update(
        &mut self,
        role: SurfaceRole,
        surface: RendererSurface,
        name: &str,
        payload: Value,
    ) -> Result<Option<Value>, String> {
        if !role.publishes(surface, name) {
            return Err("This module cannot publish that window state.".into());
        }
        let message = coding::event(name, payload).map_err(|error| error.to_string())?;
        let states = self.surfaces.entry(surface).or_default();
        if states.get(name) == Some(&message) {
            return Ok(None);
        }
        states.insert(name.to_owned(), message.clone());
        Ok(Some(message))
    }

    pub fn update_broadcast(
        &mut self,
        role: SurfaceRole,
        name: &str,
        payload: Value,
    ) -> Result<Option<Value>, String> {
        if role != SurfaceRole::Shell || !replayable_event(name) || name == "text.writeOffer" {
            return Err("This module cannot broadcast that window state.".into());
        }
        let message = coding::event(name, payload).map_err(|error| error.to_string())?;
        let mut changed = self.dynamic.get(name) != Some(&message);
        if changed {
            self.dynamic.insert(name.to_owned(), message.clone());
        }
        for surface in [
            RendererSurface::Panel,
            RendererSurface::Settings,
            RendererSurface::Onboarding,
        ] {
            let states = self.surfaces.entry(surface).or_default();
            if states.get(name) != Some(&message) {
                states.insert(name.to_owned(), message.clone());
                changed = true;
            }
        }
        Ok(changed.then_some(message))
    }

    pub fn replay(&self, surface: RendererSurface) -> impl Iterator<Item = &Value> {
        self.surfaces
            .get(&surface)
            .into_iter()
            .flat_map(|states| states.values())
    }

    pub fn replay_dynamic(&self) -> impl Iterator<Item = &Value> {
        self.dynamic.values()
    }
}

pub fn document_event(
    lifecycle: &SurfaceLifecycle,
    role: SurfaceRole,
    document: DocumentToken,
    name: &str,
    payload: Value,
) -> Result<Value, String> {
    if !role.sends(document.surface(), name) {
        return Err("This module cannot send that event to the target window.".into());
    }
    if !lifecycle.is_current(document) {
        return Err("The target renderer document is no longer ready.".into());
    }
    coding::event(name, payload).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::{RendererSurface::*, SurfaceRole::*, *};
    use serde_json::json;

    #[test]
    fn native_task_actions_reach_only_their_current_panel_document() {
        let mut windows = SurfaceLifecycle::default();
        for surface in [Panel, Settings, Onboarding] {
            windows.open(surface, true);
        }
        let panel = windows.ready(Panel).unwrap();
        let settings = windows.ready(Settings).unwrap();
        let onboarding = windows.ready(Onboarding).unwrap();
        let withdrawn = json!({
            "taskId": "task-1", "runId": "run-1",
            "unsent": {"steering": ["draft"], "followUp": []}
        });
        let actions = [
            ("task.open", json!({"taskId": "task-1"})),
            ("task.queueWithdrawn", withdrawn),
            ("panelModal.open", json!({})),
        ];
        for (name, payload) in &actions {
            for role in [Surfaces, Computer] {
                let permitted = role == Surfaces || *name != "panelModal.open";
                assert_eq!(
                    document_event(&windows, role, panel, name, payload.clone()).is_ok(),
                    permitted
                );
                for other in [settings, onboarding] {
                    assert!(document_event(&windows, role, other, name, payload.clone()).is_err());
                }
                assert!(!role.publishes(Panel, name));
            }
        }
        assert!(document_event(&windows, Surfaces, panel, "task.open", json!({})).is_err());
        assert!(!Surfaces.sends(Panel, "resources.imported"));
        windows.invalidate(Panel);
        for (name, payload) in actions {
            assert!(document_event(&windows, Surfaces, panel, name, payload).is_err());
        }
    }

    #[test]
    fn a_one_shot_requires_the_right_window_and_a_current_token() {
        let mut windows = SurfaceLifecycle::default();
        windows.open(Panel, true);
        windows.open(Settings, true);
        let panel = windows.ready(Panel).unwrap();
        let settings = windows.ready(Settings).unwrap();
        let command = json!({"id": "cmd"});
        assert!(
            document_event(
                &windows,
                Surfaces,
                panel,
                "shortcut.command",
                command.clone()
            )
            .is_ok()
        );
        assert!(
            document_event(
                &windows,
                Surfaces,
                settings,
                "shortcut.command",
                command.clone()
            )
            .is_err()
        );
        assert!(document_event(&windows, Surfaces, panel, "shortcut.command", json!({})).is_err());
        windows.invalidate(Panel);
        assert!(document_event(&windows, Surfaces, panel, "shortcut.command", command).is_err());
    }

    #[test]
    fn write_offer_replays_after_reload_only_for_the_panel() {
        use crate::bridge::outbox::BridgeOutbox;

        let mut states = SurfaceStates::default();
        let name = "text.writeOffer";
        let offer = json!({"offer": {"app": "Editor", "replaces": false}});
        let event = states
            .update(Surfaces, Panel, name, offer.clone())
            .unwrap()
            .unwrap();
        assert!(
            states
                .update(Surfaces, Panel, name, offer.clone())
                .unwrap()
                .is_none()
        );
        assert!(
            states
                .update(Surfaces, Settings, name, offer.clone())
                .is_err()
        );
        assert!(states.update(Shell, Settings, name, offer).is_err());
        assert_eq!(states.replay(Settings).count(), 0);
        assert_eq!(states.replay(Panel).collect::<Vec<_>>(), [&event]);

        let mut outbox = BridgeOutbox::default();
        let _ = outbox.set_state(event.clone());
        let _ = outbox.page_did_become_ready();
        assert_eq!(outbox.next_message(), Some(event.clone()));
        outbox.page_did_unload();
        assert_eq!(outbox.next_message(), None);
        let _ = outbox.page_did_become_ready();
        assert_eq!(outbox.next_message(), Some(event));

        let cleared = states
            .update(Surfaces, Panel, name, json!({}))
            .unwrap()
            .unwrap();
        assert_eq!(states.replay(Panel).collect::<Vec<_>>(), [&cleared]);
    }

    #[test]
    fn computer_state_requires_an_observation_and_replays_to_each_ready_consumer() {
        use crate::bridge::outbox::BridgeOutbox;

        let mut states = SurfaceStates::default();
        let name = "computer.state";
        let observed = json!({
            "host":"ready", "pointerVisible":false, "typing":true, "typingAnimation":true,
            "previews":[], "engines":[], "unsettled":{"count":0, "actionIds":[]},
            "captureConsent":null, "postEventAccess":true,
            "chrome":{
                "hostManifest":"chromeMissing", "browsers":[], "connections":[],
                "extensionIds":{"expected":"eolengaocpdgjapbjdfpfcokjpgjaedi"},
                "extensionFolder":{"status":"unbundled"}
            }
        });
        for surface in [Panel, Settings] {
            assert_eq!(states.replay(surface).count(), 0);
            let event = states
                .update(Computer, surface, name, observed.clone())
                .unwrap()
                .unwrap();
            assert!(
                states
                    .update(Computer, surface, name, observed.clone())
                    .unwrap()
                    .is_none()
            );
            let mut outbox = BridgeOutbox::default();
            for _ in 0..2 {
                for state in states.replay(surface) {
                    let _ = outbox.set_state(state.clone());
                }
                assert_eq!(outbox.next_message(), None);
                let _ = outbox.page_did_become_ready();
                assert_eq!(outbox.next_message(), Some(event.clone()));
                let _ = outbox.completed(outbox.generation());
                assert_eq!(outbox.next_message(), None);
                outbox.page_did_unload();
            }
        }
        assert!(states.update(Computer, Onboarding, name, observed).is_err());
        assert_eq!(states.replay(Onboarding).count(), 0);
    }

    #[test]
    fn trust_states_follow_real_changes_and_replay_only_to_their_target() {
        let mut states = SurfaceStates::default();
        for name in ["accessibility.trust", "screenRecording.trust"] {
            for trusted in [false, true] {
                let payload = json!({"trusted": trusted});
                assert!(
                    states
                        .update(Surfaces, Settings, name, payload.clone())
                        .unwrap()
                        .is_some()
                );
                assert!(
                    states
                        .update(Surfaces, Settings, name, payload)
                        .unwrap()
                        .is_none()
                );
            }
        }
        assert!(
            states
                .update(Surfaces, Settings, "shortcut.command", json!({"id":"cmd"}))
                .is_err()
        );
        assert!(
            states
                .update(Surfaces, Settings, "accessibility.trust", json!({}))
                .is_err()
        );
        assert_eq!(states.replay(Panel).count(), 0);
        let replay = states.replay(Settings).collect::<Vec<_>>();
        assert_eq!(replay.len(), 2);
        assert!(
            replay
                .iter()
                .all(|event| event["payload"]["trusted"] == true)
        );
    }

    #[test]
    fn shell_broadcast_updates_fixed_and_dynamic_replay_once() {
        let mut states = SurfaceStates::default();
        let speech = json!({"speaking": true});
        let event = states
            .update_broadcast(Shell, "speech.state", speech.clone())
            .unwrap()
            .unwrap();
        assert!(
            states
                .update_broadcast(Shell, "speech.state", speech)
                .unwrap()
                .is_none()
        );
        for surface in [Panel, Settings, Onboarding] {
            assert_eq!(states.replay(surface).collect::<Vec<_>>(), [&event]);
        }
        assert_eq!(states.replay_dynamic().collect::<Vec<_>>(), [&event]);
        assert!(
            states
                .update_broadcast(Surfaces, "speech.state", json!({"speaking": false}))
                .is_err()
        );
        assert!(
            states
                .update_broadcast(Shell, "text.writeOffer", json!({}))
                .is_err()
        );
    }
}
