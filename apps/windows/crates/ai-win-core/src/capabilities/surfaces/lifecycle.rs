use super::RendererSurface;
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct DocumentToken {
    surface: RendererSurface,
    generation: u64,
}

impl DocumentToken {
    pub fn surface(self) -> RendererSurface {
        self.surface
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SurfaceChange {
    Opened,
    Ready(DocumentToken),
    Invalidated(DocumentToken),
    Visibility(bool),
    DisplayChanged,
    AppearanceChanged,
    Closed,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SurfaceEvent {
    pub surface: RendererSurface,
    pub instance: u64,
    pub change: SurfaceChange,
}

#[derive(Clone, Copy, Debug)]
struct Snapshot {
    instance: u64,
    document: Option<DocumentToken>,
    visible: bool,
    display_changed: bool,
    appearance_changed: bool,
}

/// Window and document identities share a monotonically increasing counter for the shell lifetime.
/// Only the latest per-window state is kept until the next UI pump. Comparing with what modules
/// already saw retains invalidation/closure even when a window is replaced before that pump.
#[derive(Debug, Default)]
pub struct SurfaceLifecycle {
    serial: u64,
    current: BTreeMap<RendererSurface, Snapshot>,
    delivered: BTreeMap<RendererSurface, Snapshot>,
}

impl SurfaceLifecycle {
    pub fn open(&mut self, surface: RendererSurface, visible: bool) -> Option<u64> {
        if self.current.contains_key(&surface) {
            return None;
        }
        let instance = self.next()?;
        self.current.insert(
            surface,
            Snapshot {
                instance,
                document: None,
                visible,
                display_changed: false,
                appearance_changed: false,
            },
        );
        Some(instance)
    }

    pub fn instance(&self, surface: RendererSurface) -> Option<u64> {
        self.current.get(&surface).map(|current| current.instance)
    }

    pub fn ready(&mut self, surface: RendererSurface) -> Option<DocumentToken> {
        let snapshot = self.current.get(&surface)?;
        if let Some(document) = snapshot.document {
            return Some(document);
        }
        let document = DocumentToken {
            surface,
            generation: self.next()?,
        };
        self.current.get_mut(&surface)?.document = Some(document);
        Some(document)
    }

    pub fn document(&self, surface: RendererSurface) -> Option<DocumentToken> {
        self.current.get(&surface)?.document
    }

    pub fn is_current(&self, document: DocumentToken) -> bool {
        self.document(document.surface) == Some(document)
    }

    pub fn invalidate(&mut self, surface: RendererSurface) {
        if let Some(snapshot) = self.current.get_mut(&surface) {
            snapshot.document = None;
        }
    }

    pub fn close(&mut self, surface: RendererSurface) {
        self.current.remove(&surface);
    }

    pub fn visibility(&mut self, surface: RendererSurface, visible: bool) {
        if let Some(snapshot) = self.current.get_mut(&surface) {
            snapshot.visible = visible;
        }
    }

    pub fn display_changed(&mut self, surface: RendererSurface) {
        if let Some(snapshot) = self.current.get_mut(&surface) {
            snapshot.display_changed = true;
        }
    }

    pub fn appearance_changed(&mut self) {
        for snapshot in self.current.values_mut() {
            snapshot.appearance_changed = true;
        }
    }

    pub fn drain(&mut self) -> Vec<SurfaceEvent> {
        use RendererSurface::*;
        let mut events = Vec::new();
        for surface in [Panel, Settings, Onboarding] {
            let before = self.delivered.get(&surface).copied();
            let after = self.current.get_mut(&surface);
            let same_window =
                before.map(|item| item.instance) == after.as_ref().map(|item| item.instance);
            let same_document = before.and_then(|item| item.document)
                == after.as_ref().and_then(|item| item.document);
            let mut emit = |instance, change| {
                events.push(SurfaceEvent {
                    surface,
                    instance,
                    change,
                });
            };
            if let Some(old) = before {
                if !same_document && let Some(document) = old.document {
                    emit(old.instance, SurfaceChange::Invalidated(document));
                }
                if !same_window {
                    emit(old.instance, SurfaceChange::Closed);
                }
            }
            if let Some(new) = after {
                if !same_window {
                    emit(new.instance, SurfaceChange::Opened);
                }
                if !same_window || before.is_some_and(|old| old.visible != new.visible) {
                    emit(new.instance, SurfaceChange::Visibility(new.visible));
                }
                if std::mem::take(&mut new.display_changed) {
                    emit(new.instance, SurfaceChange::DisplayChanged);
                }
                if std::mem::take(&mut new.appearance_changed) {
                    emit(new.instance, SurfaceChange::AppearanceChanged);
                }
                if !same_document && let Some(document) = new.document {
                    emit(new.instance, SurfaceChange::Ready(document));
                }
                self.delivered.insert(surface, *new);
            } else {
                self.delivered.remove(&surface);
            }
        }
        events
    }

    fn next(&mut self) -> Option<u64> {
        self.serial = self.serial.checked_add(1)?;
        Some(self.serial)
    }
}

#[cfg(test)]
mod tests {
    use super::{RendererSurface::*, SurfaceChange::*, *};

    #[test]
    fn background_turns_deliver_ready_once_and_reject_the_invalidated_token() {
        let mut windows = SurfaceLifecycle::default();
        let instance = windows.open(Panel, false).unwrap();
        assert_eq!(windows.ready(Settings), None);
        let panel = windows.ready(Panel).unwrap();
        assert!(windows.is_current(panel));
        assert_eq!(windows.ready(Panel), Some(panel));
        assert_eq!(
            windows.drain(),
            [Opened, Visibility(false), Ready(panel)].map(|change| SurfaceEvent {
                surface: Panel,
                instance,
                change,
            }),
        );
        assert!(windows.drain().is_empty());

        windows.invalidate(Panel);
        assert!(!windows.is_current(panel));
        let next = windows.ready(Panel).unwrap();
        assert_ne!(panel, next);
        assert_eq!(
            windows.drain().iter().map(|e| e.change).collect::<Vec<_>>(),
            [Invalidated(panel), Ready(next)],
        );
    }

    #[test]
    fn reopening_before_wake_closes_the_original_instance_and_drops_its_token() {
        let mut windows = SurfaceLifecycle::default();
        let old = windows.open(Settings, true).unwrap();
        let old_document = windows.ready(Settings).unwrap();
        assert_eq!(windows.drain().len(), 3);

        windows.close(Settings);
        let new = windows.open(Settings, false).unwrap();
        assert!(new > old);
        assert!(!windows.is_current(old_document));
        let next = windows.ready(Settings).unwrap();
        assert_eq!(
            windows.drain(),
            [
                (old, Invalidated(old_document)),
                (old, Closed),
                (new, Opened),
                (new, Visibility(false)),
                (new, Ready(next))
            ]
            .map(|(instance, change)| SurfaceEvent {
                surface: Settings,
                instance,
                change
            },),
        );
    }

    #[test]
    fn visibility_and_display_updates_coalesce_during_one_message_turn() {
        let mut windows = SurfaceLifecycle::default();
        let instance = windows.open(Onboarding, false).unwrap();
        assert_eq!(windows.drain().len(), 2);
        for _ in 0..100 {
            windows.visibility(Onboarding, false);
            windows.visibility(Onboarding, true);
            windows.display_changed(Onboarding);
            windows.appearance_changed();
        }
        assert_eq!(
            windows.drain(),
            [Visibility(true), DisplayChanged, AppearanceChanged].map(|change| SurfaceEvent {
                surface: Onboarding,
                instance,
                change,
            }),
        );
        assert!(windows.drain().is_empty());
    }
}
