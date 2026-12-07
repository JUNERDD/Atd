use crate::win32::Surface;
use ai_win_core::capabilities::surfaces::RendererSurface;

pub(in crate::app) fn fixed(surface: &Surface) -> Option<RendererSurface> {
    match surface {
        Surface::Panel => Some(RendererSurface::Panel),
        Surface::Settings => Some(RendererSurface::Settings),
        Surface::Onboarding => Some(RendererSurface::Onboarding),
        _ => None,
    }
}

impl From<RendererSurface> for Surface {
    fn from(value: RendererSurface) -> Self {
        match value {
            RendererSurface::Panel => Self::Panel,
            RendererSurface::Settings => Self::Settings,
            RendererSurface::Onboarding => Self::Onboarding,
        }
    }
}
