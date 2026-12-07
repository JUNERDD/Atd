mod lifecycle;
mod ready;
mod state;
mod wake;

pub use lifecycle::{DocumentToken, SurfaceChange, SurfaceEvent, SurfaceLifecycle};
pub use ready::{WindowActions, WindowSignal, WindowSignals};
pub use state::{SurfaceStates, document_event};
pub use wake::WakeGate;

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum RendererSurface {
    Panel,
    Settings,
    Onboarding,
}

#[derive(Clone, Copy, Debug)]
pub struct NativeSurface<Handle, Appearance> {
    pub hwnd: Handle,
    pub instance: u64,
    pub visible: bool,
    pub dpi: u32,
    pub appearance: Appearance,
}

/// Capabilities for shell-owned renderer windows. User apps and plugin windows have separate
/// owners. A module can neither navigate a renderer window nor choose an arbitrary HWND.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum SurfaceRole {
    #[default]
    Shell,
    Surfaces,
    Computer,
    SystemIntegration,
}

impl SurfaceRole {
    pub fn restrict(self, role: Self) -> Self {
        if self == Self::Shell { role } else { self }
    }

    pub fn observes(self, surface: RendererSurface) -> bool {
        matches!(self, Self::Shell | Self::Surfaces) || surface != RendererSurface::Onboarding
    }

    pub fn opens_settings(self) -> bool {
        self != Self::Computer
    }

    pub fn opens_settings_section(self, section: Option<&str>) -> bool {
        self.opens_settings() || section == Some("computer")
    }

    pub fn changes_visibility(self, surface: RendererSurface) -> bool {
        self == Self::Shell || surface == RendererSurface::Panel
    }

    pub fn sends(self, surface: RendererSurface, name: &str) -> bool {
        if !self.observes(surface)
            || replayable_event(name)
            || (panel_event(name) && surface != RendererSurface::Panel)
        {
            return false;
        }
        match self {
            Self::Shell => true,
            Self::Surfaces => {
                surface == RendererSurface::Panel
                    && (panel_event(name)
                        || matches!(
                            name,
                            "shortcuts.changed"
                                | "task.open"
                                | "panelModal.open"
                                | "task.queueWithdrawn"
                        ))
            }
            Self::Computer => {
                surface == RendererSurface::Panel
                    && matches!(name, "task.open" | "task.queueWithdrawn")
            }
            Self::SystemIntegration => {
                surface == RendererSurface::Panel
                    && matches!(
                        name,
                        "task.open" | "shortcut.command" | "update.releaseNotes"
                    )
            }
        }
    }

    pub fn publishes(self, surface: RendererSurface, name: &str) -> bool {
        if !self.observes(surface) {
            return false;
        }
        if name == "text.writeOffer" {
            return surface == RendererSurface::Panel
                && matches!(self, Self::Shell | Self::Surfaces);
        }
        match self {
            Self::Shell => replayable_event(name),
            Self::Surfaces => matches!(
                name,
                "miniPanel.state" | "accessibility.trust" | "screenRecording.trust"
            ),
            Self::Computer => name == "computer.state",
            Self::SystemIntegration => {
                name == "userApp.pins"
                    || surface == RendererSurface::Panel && name == "update.state"
            }
        }
    }
}

pub fn panel_event(name: &str) -> bool {
    matches!(
        name,
        "shortcut.command"
            | "shortcut.screenshot"
            | "selection.ask"
            | "task.new"
            | "commandProgress.action"
            | "commandOptions.picked"
            | "recording.ask"
            | "recording.askStop"
            | "recording.askOpen"
            | "captureText.run"
            | "captureText.action"
    )
}

pub fn replayable_event(name: &str) -> bool {
    matches!(
        name,
        "speech.state"
            | "computer.state"
            | "miniPanel.state"
            | "accessibility.trust"
            | "screenRecording.trust"
            | "update.state"
            | "userApp.pins"
            | "text.writeOffer"
    )
}

pub fn valid_settings_section(section: &str) -> bool {
    // Matches the Settings renderer navigation IDs, including its Apps alias.
    matches!(
        section,
        "general"
            | "agent"
            | "providers"
            | "permissions"
            | "computer"
            | "commands"
            | "automations"
            | "memory"
            | "extensions"
            | "about"
            | "diagnostics"
            | "apps"
    )
}

#[cfg(test)]
mod tests {
    use super::{RendererSurface::*, SurfaceRole::*, *};

    #[test]
    fn active_shortcuts_and_progress_are_panel_only_and_never_state() {
        for role in [Shell, Surfaces, Computer, SystemIntegration] {
            for event in ["shortcut.command", "commandProgress.action"] {
                assert!(!role.sends(Settings, event));
                assert!(!role.sends(Onboarding, event));
                assert!(!role.publishes(Panel, event));
            }
        }
        assert!(Surfaces.sends(Panel, "shortcut.command"));
        assert!(Surfaces.sends(Panel, "commandProgress.action"));
    }

    #[test]
    fn a_scoped_registration_cannot_reassign_its_role() {
        assert_eq!(Shell.restrict(Computer), Computer);
        for role in [Surfaces, Computer, SystemIntegration] {
            assert_eq!(role.restrict(Shell), role);
            assert_eq!(role.restrict(Surfaces), role);
            assert_eq!(role.restrict(SystemIntegration), role);
        }
    }

    #[test]
    fn computer_can_publish_to_its_two_consumers_and_open_its_own_settings() {
        assert!(Computer.publishes(Panel, "computer.state"));
        assert!(Computer.publishes(Settings, "computer.state"));
        assert!(!Computer.publishes(Onboarding, "computer.state"));
        assert!(!Computer.sends(Panel, "computer.state"));
        assert!(!Computer.changes_visibility(Settings));
        assert!(!Computer.opens_settings());
        assert!(Computer.opens_settings_section(Some("computer")));
        for section in [None, Some("general"), Some("permissions"), Some("apps")] {
            assert!(!Computer.opens_settings_section(section));
        }
        assert!(!Surfaces.publishes(Settings, "computer.state"));
    }

    #[test]
    fn replay_uses_described_state_events_and_real_settings_destinations() {
        assert!(Surfaces.publishes(Settings, "screenRecording.trust"));
        assert!(Surfaces.publishes(Settings, "accessibility.trust"));
        assert!(!replayable_event("computer.screenSharing"));
        assert!(!replayable_event("service.state"));
        assert!(valid_settings_section("diagnostics"));
        assert!(valid_settings_section("apps"));
        assert!(!valid_settings_section("system-microphone"));
        assert!(!valid_settings_section("https://example.com"));
    }
}
