use crate::win32::{
    backdrop::Material,
    dpi_geometry::{self, Placement, Rect, Size},
    placement::{Monitor, PanelPreferences},
};
use windows::Win32::UI::WindowsAndMessaging::*;

#[derive(Clone, Copy, Debug, Default)]
pub enum Presentation {
    #[default]
    Glass,
    Opaque,
    FloatingGlass,
    FloatingOpaque,
}

impl Presentation {
    pub fn opaque(self) -> bool {
        matches!(self, Self::Opaque | Self::FloatingOpaque)
    }

    pub fn floating(self) -> bool {
        matches!(self, Self::FloatingGlass | Self::FloatingOpaque)
    }
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub enum Surface {
    Panel,
    Settings,
    Onboarding,
    View { task: String, call: String },
    UserApp(String),
    UserAppProfile(String),
    Plugin { id: String, name: String },
}

impl Surface {
    pub fn takes_foreground(&self) -> bool {
        matches!(
            self,
            Self::Settings | Self::View { .. } | Self::UserApp(_) | Self::Plugin { .. }
        )
    }

    pub fn style(&self, presentation: Presentation) -> (WINDOW_STYLE, WINDOW_EX_STYLE) {
        let window = WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN;
        if presentation.floating() {
            return (window, WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST);
        }
        match self {
            Self::Panel => (window, WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW),
            Self::Onboarding => (
                WS_POPUP | WS_CLIPCHILDREN,
                WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
            ),
            _ => (window, WS_EX_APPWINDOW),
        }
    }

    pub fn material(&self) -> Material {
        match self {
            Self::Panel | Self::Settings => Material::Acrylic,
            Self::Onboarding => Material::Stage,
            Self::View { .. }
            | Self::UserApp(_)
            | Self::UserAppProfile(_)
            | Self::Plugin { .. } => Material::Mica,
        }
    }

    pub fn minimum(&self) -> Size {
        match self {
            Self::Panel | Self::Settings => Size::new(320.0, 400.0),
            _ => Size::new(320.0, 240.0),
        }
    }

    pub fn frame(&self, monitor: &Monitor, prefs: &PanelPreferences, size: Option<Size>) -> Rect {
        match self {
            Self::Panel => prefs.frame(monitor, Size::new(500.0, 680.0), self.minimum()),
            Self::Onboarding => monitor.screen,
            _ => {
                let initial = match self {
                    Self::Settings => Size::new(1000.0, 720.0),
                    Self::View { .. } => Size::new(560.0, 640.0),
                    _ => Size::new(640.0, 640.0),
                };
                dpi_geometry::frame(
                    monitor.work,
                    monitor.dpi,
                    size.unwrap_or(initial),
                    self.minimum(),
                    Placement::Center,
                    None,
                )
            }
        }
    }
}
