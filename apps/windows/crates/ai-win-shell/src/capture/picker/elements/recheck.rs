use super::{
    Bounds, CHANGED, Target, active,
    authority::Access,
    evidence::{Request, same_boundaries},
    uia,
};
use std::{
    sync::{
        Arc, Mutex, Weak,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, RecvTimeoutError},
    },
    time::{Duration, Instant},
};

const WATCH_INTERVAL: Duration = Duration::from_millis(80);

pub(super) struct Watch {
    pub(super) target: Target,
    pub(super) live: Arc<AtomicBool>,
    pub(super) verified: Weak<Mutex<Option<Instant>>>,
    pub(super) automation: uia::Root,
    pub(super) access: Access,
    pub(super) first: Vec<Bounds>,
    pub(super) commands: Receiver<Request>,
}

impl Watch {
    pub(super) fn run(self) {
        let current = || active(self.target, &self.live);
        loop {
            let query = match self.commands.recv_timeout(WATCH_INTERVAL) {
                Ok(query) => Some(query),
                Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => break,
            };
            let Some(verified) = self.verified.upgrade() else {
                break;
            };
            let mut ready = self.access.allowed() && self.automation.current(&current);
            if let Some(query) = query {
                let same = if ready {
                    self.verify(&query, &current)
                } else {
                    Err(CHANGED.into())
                };
                ready &= self.access.allowed() && self.automation.current(&current);
                if let Ok(mut seen) = verified.lock() {
                    *seen = ready.then(Instant::now);
                }
                let _ = query
                    .result
                    .send(if ready { same } else { Err(CHANGED.into()) });
            } else if let Ok(mut seen) = verified.lock() {
                *seen = ready.then(Instant::now);
            }
            if !ready {
                self.live.store(false, Ordering::Release);
                break;
            }
        }
    }

    fn verify(&self, query: &Request, current: &impl Fn() -> bool) -> Result<Vec<Bounds>, String> {
        let active_query = || {
            !query.cancel.load(Ordering::Acquire) && Instant::now() < query.deadline && current()
        };
        // Use this very MTA's original UIA root and focus. regions checks that identity and the
        // protected metadata before and after walking the physical bounds. Never send its first
        // reading alone, and never replace it with coordinates from a changed tree.
        let after = self.automation.regions(self.target, &active_query);
        after.and_then(|after| {
            if active_query() && same_boundaries(&self.first, &after) {
                Ok(after)
            } else {
                Err(CHANGED.into())
            }
        })
    }
}
