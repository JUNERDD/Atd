use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

/// A cancelled COM proxy may never return. Keep its reservation until the worker really exits.
/// This cap is process-wide, even if a panel document or HWND is replaced.
#[derive(Default)]
pub(super) struct Budget(Arc<AtomicUsize>);

const MAX_WORKERS: usize = 3;

impl Budget {
    pub(super) fn claim(&self) -> Option<Permit> {
        self.0
            .try_update(Ordering::AcqRel, Ordering::Acquire, |count| {
                (count < MAX_WORKERS).then_some(count + 1)
            })
            .ok()?;
        Some(Permit(self.0.clone()))
    }
}

pub(super) struct Permit(Arc<AtomicUsize>);

impl Drop for Permit {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::mpsc, thread};

    #[test]
    fn a_cancelled_nonreturning_provider_does_not_prevent_the_next_legitimate_worker() {
        let budget = Budget::default();
        let (unblock, blocked) = mpsc::channel::<()>();
        let first = budget.claim().unwrap();
        let orphan = thread::spawn(move || {
            let _reservation = first;
            blocked.recv().unwrap();
        });
        // A timed-out receiver is retired immediately. Its worker is deliberately still stuck.
        let legitimate = budget.claim().unwrap();
        assert!(budget.claim().is_some());
        drop(legitimate);
        let second = budget.claim().unwrap();
        let third = budget.claim().unwrap();
        assert!(budget.claim().is_none());
        unblock.send(()).unwrap();
        orphan.join().unwrap();
        assert!(budget.claim().is_some());
        drop((second, third));
    }
}
