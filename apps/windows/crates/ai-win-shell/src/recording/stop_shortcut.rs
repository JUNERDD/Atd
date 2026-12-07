use ai_win_core::{capabilities::surfaces::DocumentToken, hotkeys::Accelerator};
use std::{
    cell::{Cell, RefCell},
    rc::{Rc, Weak},
};

thread_local! {
    static ACTIVE: RefCell<Weak<StopShortcut>> = const { RefCell::new(Weak::new()) };
}

pub(super) struct StopShortcut {
    token: DocumentToken,
    ready: Cell<bool>,
    accepted: Cell<Option<Accelerator>>,
}

impl StopShortcut {
    pub fn open(token: DocumentToken) -> Rc<Self> {
        let stop = Rc::new(Self {
            token,
            ready: Cell::new(false),
            accepted: Cell::new(None),
        });
        ACTIVE.with_borrow_mut(|active| *active = Rc::downgrade(&stop));
        stop
    }

    pub fn take(&self, ready: bool) -> Option<Accelerator> {
        self.ready.set(ready);
        self.accepted.take().filter(|_| ready)
    }
}

/// The caller has already proved a physical, active registered Record shortcut. This entry
/// consumes only that typed operation, only for the same document, and never holds a hook.
pub(in crate::capabilities::surfaces) fn request(
    token: DocumentToken,
    shortcut: Accelerator,
) -> bool {
    ACTIVE.with_borrow(|active| {
        active.upgrade().is_some_and(|state| {
            if state.token != token {
                return false;
            }
            if state.ready.replace(false) {
                state.accepted.set(Some(shortcut));
            }
            true
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ai_win_core::capabilities::surfaces::{RendererSurface::Panel, SurfaceLifecycle};

    #[test]
    fn recording_stop_shortcut_is_one_shot_and_document_bound() {
        let mut lifecycle = SurfaceLifecycle::default();
        lifecycle.open(Panel, true).unwrap();
        let previous = lifecycle.ready(Panel).unwrap();
        lifecycle.invalidate(Panel);
        let owner = lifecycle.ready(Panel).unwrap();
        let key = Accelerator::parse("Control+Alt+R").unwrap();
        let scoped = StopShortcut::open(owner);
        assert!(scoped.take(true).is_none());
        assert!(!request(previous, key));
        assert!(request(owner, key));
        assert!(request(owner, key));
        assert_eq!(scoped.take(true), Some(key));
        assert!(scoped.take(false).is_none());
        drop(scoped);
        assert!(!request(owner, key));
    }
}
