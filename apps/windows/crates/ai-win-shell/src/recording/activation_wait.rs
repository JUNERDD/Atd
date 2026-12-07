use std::{
    sync::{
        atomic::{AtomicUsize, Ordering},
        mpsc::{Receiver, RecvTimeoutError},
    },
    time::{Duration, Instant},
};

const CANCEL_POLL: Duration = Duration::from_millis(20);
const MAX_PENDING: usize = 2;

pub(super) struct Pending<'a>(&'a AtomicUsize);

impl<'a> Pending<'a> {
    pub fn enter(slots: &'a AtomicUsize) -> Option<Self> {
        slots
            .try_update(Ordering::AcqRel, Ordering::Acquire, |count| {
                (count < MAX_PENDING).then_some(count + 1)
            })
            .ok()
            .map(|_| Self(slots))
    }
}

impl Drop for Pending<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum WaitError {
    Cancelled,
    Timeout,
    Disconnected,
}

pub(super) fn wait_for_completion(
    received: &Receiver<()>,
    deadline: Instant,
    allowed: &impl Fn() -> bool,
) -> Result<(), WaitError> {
    loop {
        if !allowed() {
            return Err(WaitError::Cancelled);
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(WaitError::Timeout);
        }
        match received.recv_timeout(remaining.min(CANCEL_POLL)) {
            Ok(()) if allowed() && Instant::now() < deadline => return Ok(()),
            Ok(()) | Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return Err(WaitError::Disconnected),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        cell::Cell,
        sync::mpsc::{TrySendError, sync_channel},
    };

    #[test]
    fn cancellation_releases_wait_and_allows_immediate_retry_before_slow_callback() {
        let slots = AtomicUsize::new(0);
        let slow = Pending::enter(&slots).unwrap();
        let (late_reply, abandoned) = sync_channel(1);
        let checks = Cell::new(0);
        let until_cancelled = || {
            checks.set(checks.get() + 1);
            checks.get() == 1
        };
        assert_eq!(
            wait_for_completion(
                &abandoned,
                Instant::now() + Duration::from_secs(1),
                &until_cancelled
            ),
            Err(WaitError::Cancelled)
        );
        drop(abandoned);
        let retry = Pending::enter(&slots).unwrap();
        assert!(Pending::enter(&slots).is_none());
        let (fast_reply, active) = sync_channel(1);
        fast_reply.try_send(()).unwrap();
        assert_eq!(
            wait_for_completion(&active, Instant::now() + Duration::from_secs(1), &|| true),
            Ok(())
        );
        assert_eq!(late_reply.try_send(()), Err(TrySendError::Disconnected(())));
        drop(slow);
        drop(retry);
        assert_eq!(slots.load(Ordering::Acquire), 0);
    }

    #[test]
    fn expiry_and_cancellation_after_a_delivered_signal_fail_closed() {
        let (reply, received) = sync_channel(1);
        assert_eq!(
            wait_for_completion(&received, Instant::now(), &|| true),
            Err(WaitError::Timeout)
        );
        reply.try_send(()).unwrap();
        let checks = Cell::new(0);
        let current = || {
            checks.set(checks.get() + 1);
            checks.get() == 1
        };
        assert_eq!(
            wait_for_completion(&received, Instant::now() + Duration::from_secs(1), &current),
            Err(WaitError::Cancelled)
        );
    }
}
