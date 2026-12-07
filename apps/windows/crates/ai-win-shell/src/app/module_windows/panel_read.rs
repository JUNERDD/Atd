use super::{DocumentToken, ModuleWindows, RendererSurface, SurfaceRole};
use std::sync::{
    Arc, Weak,
    atomic::{AtomicBool, Ordering},
};

/// The selection provider admits at most one read. Its worker observes the window change
/// immediately, including a hide followed by a show before ordinary STA events are drained.
#[derive(Default)]
pub(super) struct PanelRead {
    active: Option<(Weak<AtomicBool>, bool)>,
}

impl PanelRead {
    fn bind(&mut self, visible: bool) -> Arc<AtomicBool> {
        self.invalidate();
        let flag = Arc::new(AtomicBool::new(true));
        self.active = Some((Arc::downgrade(&flag), visible));
        flag
    }

    pub(super) fn hidden(&mut self) {
        if self.active.as_ref().is_some_and(|(_, required)| *required) {
            self.invalidate();
        }
    }

    pub(super) fn invalidate(&mut self) {
        if let Some((flag, _)) = self.active.take()
            && let Some(flag) = flag.upgrade()
        {
            flag.store(false, Ordering::Release);
        }
    }
}

impl Drop for PanelRead {
    fn drop(&mut self) {
        self.invalidate();
    }
}

impl ModuleWindows {
    pub(crate) fn bind_panel_read(
        &self,
        token: DocumentToken,
        visible: bool,
    ) -> Option<Arc<AtomicBool>> {
        let panel = RendererSurface::Panel;
        if self.role != SurfaceRole::Surfaces
            || self.document(panel) != Some(token)
            || (visible && !self.owner(panel).ok()?.visible)
        {
            return None;
        }
        Some(self.shared.borrow_mut().panel_read.bind(visible))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hiding_retires_the_task_before_dispatch_and_reopening_never_revives_it() {
        let mut panel = PanelRead::default();
        let first = panel.bind(true);
        panel.hidden();
        assert!(!first.load(Ordering::Acquire));
        let second = panel.bind(true);
        assert!(second.load(Ordering::Acquire));
        assert!(!first.load(Ordering::Acquire));
        panel.invalidate();
        assert!(!second.load(Ordering::Acquire));
    }

    #[test]
    fn a_separately_prompted_read_survives_hiding_but_never_navigation() {
        let mut panel = PanelRead::default();
        let first = panel.bind(false);
        panel.hidden();
        assert!(first.load(Ordering::Acquire));
        panel.invalidate();
        assert!(!first.load(Ordering::Acquire));
        let closing = panel.bind(false);
        drop(panel);
        assert!(!closing.load(Ordering::Acquire));
    }
}
