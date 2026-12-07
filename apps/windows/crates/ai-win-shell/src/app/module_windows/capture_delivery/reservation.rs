use std::{
    cell::RefCell,
    rc::{Rc, Weak},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

/// Held on the STA from the start of the picker through the hand-off of its encoded file.
/// Background devices receive the revocation flag without reserving a future delivery.
pub(crate) struct CaptureReservation {
    pub(crate) live: Arc<AtomicBool>,
}
impl CaptureReservation {
    pub(crate) fn active(&self) -> bool {
        self.live.load(Ordering::Acquire)
    }
}

#[derive(Default)]
pub(in crate::app) struct CaptureSlot(RefCell<Weak<CaptureReservation>>);
impl CaptureSlot {
    pub(in crate::app) fn busy(&self) -> bool {
        self.0
            .borrow()
            .upgrade()
            .is_some_and(|capture| capture.active())
    }

    pub(in crate::app) fn reserve(&self, live: Arc<AtomicBool>) -> Option<Rc<CaptureReservation>> {
        if self.busy() || !live.load(Ordering::Acquire) {
            return None;
        }
        let capture = Rc::new(CaptureReservation { live });
        self.0.replace(Rc::downgrade(&capture));
        Some(capture)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_earlier_preview_cannot_claim_an_active_recordings_delivery_slot() {
        let slot = CaptureSlot::default();
        let worker_flag = Arc::new(AtomicBool::new(true));
        let capture = slot.reserve(worker_flag.clone()).unwrap();
        assert!(slot.busy());
        assert!(slot.reserve(worker_flag.clone()).is_none());
        drop(capture);
        assert!(!slot.busy());
        assert!(worker_flag.load(Ordering::Acquire));
    }

    #[test]
    fn a_revoked_capture_cannot_claim_a_slot_in_its_replacement_document() {
        let slot = CaptureSlot::default();
        let former = slot.reserve(Arc::new(AtomicBool::new(true))).unwrap();
        former.live.store(false, Ordering::Release);
        assert!(slot.reserve(former.live.clone()).is_none());
        let next = slot.reserve(Arc::new(AtomicBool::new(true))).unwrap();
        assert!(next.active());
        assert!(!former.active());
    }
}
