use super::{CHANGED, UNSUPPORTED};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, SyncSender, TryRecvError, sync_channel},
    },
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(in crate::capabilities::surfaces::capture) struct Bounds {
    pub left: u32,
    pub top: u32,
    pub right: u32,
    pub bottom: u32,
}

pub(super) const VERIFY_LIMIT: Duration = Duration::from_secs(3);

pub(super) struct Request {
    pub(super) result: SyncSender<Result<Vec<Bounds>, String>>,
    pub(super) cancel: Arc<AtomicBool>,
    pub(super) deadline: Instant,
}

pub(in crate::capabilities::surfaces::capture) struct Verification {
    receive: Receiver<Result<Vec<Bounds>, String>>,
    cancel: Arc<AtomicBool>,
    deadline: Instant,
}

impl Verification {
    pub(super) fn start(worker: &SyncSender<Request>) -> Result<Self, String> {
        let (result, receive) = sync_channel(1);
        let cancel = Arc::new(AtomicBool::new(false));
        let deadline = Instant::now() + VERIFY_LIMIT;
        worker
            .try_send(Request {
                result,
                cancel: cancel.clone(),
                deadline,
            })
            .map_err(|_| UNSUPPORTED)?;
        Ok(Self {
            receive,
            cancel,
            deadline,
        })
    }

    pub fn poll(&self) -> Result<Option<Vec<Bounds>>, String> {
        if Instant::now() >= self.deadline {
            return Err(CHANGED.into());
        }
        match self.receive.try_recv() {
            Ok(result) => result.map(Some),
            Err(TryRecvError::Empty) => Ok(None),
            Err(TryRecvError::Disconnected) => Err(CHANGED.into()),
        }
    }
}

impl Drop for Verification {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Release);
    }
}

pub(super) fn same_boundaries(first: &[Bounds], second: &[Bounds]) -> bool {
    !first.is_empty() && first == second
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bounds(left: u32) -> Bounds {
        Bounds {
            left,
            top: 20,
            right: left + 20,
            bottom: 50,
        }
    }

    #[test]
    fn post_frame_evidence_must_match_the_complete_first_sample() {
        let first = [bounds(10), bounds(50)];
        assert!(same_boundaries(&first, &first));
        assert!(!same_boundaries(&first, &[bounds(9), bounds(50)]));
        assert!(!same_boundaries(&first, &[bounds(10)]));
        assert!(!same_boundaries(&first, &[bounds(50), bounds(10)]));
        assert!(!same_boundaries(&[], &[]));
    }

    #[test]
    fn revoking_a_frozen_frame_cancels_its_late_worker_query() {
        let (send, receive) = sync_channel(1);
        let pending = Verification::start(&send).unwrap();
        let worker = receive.recv().unwrap();
        assert!(pending.poll().unwrap().is_none());
        drop(pending);
        assert!(worker.cancel.load(Ordering::Acquire));
        assert!(worker.result.send(Ok(vec![bounds(10)])).is_err());
    }
    #[test]
    fn a_completed_sample_cannot_publish_after_its_frame_deadline() {
        let (send, receive) = sync_channel(1);
        let mut pending = Verification::start(&send).unwrap();
        let worker = receive.recv().unwrap();
        worker.result.send(Ok(vec![bounds(10)])).unwrap();
        pending.deadline = Instant::now();
        assert!(pending.poll().is_err());
    }
}
