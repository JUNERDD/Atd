use super::super::worker::Gate;
use ai_win_core::capabilities::arbiter::Lease;
use std::sync::Arc;

pub(super) fn retain_lease(gate: Gate, lease: Lease) -> Gate {
    Arc::new(move || {
        // Every worker request keeps this gate alive until the request itself has returned.
        let _lease = &lease;
        gate()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ai_win_core::capabilities::arbiter::{DeviceArbiter, DeviceResource::ForegroundInput};
    use std::{
        sync::{
            atomic::{AtomicBool, Ordering},
            mpsc::sync_channel,
        },
        thread,
        time::Duration,
    };

    #[test]
    fn cancelled_wait_keeps_the_running_edit_lease_until_worker_exit() {
        let arbiter = DeviceArbiter::default();
        let lease = arbiter.claim(&[ForegroundInput]).unwrap();
        let live = Arc::new(AtomicBool::new(true));
        let active = live.clone();
        let gate = retain_lease(Arc::new(move || active.load(Ordering::Acquire)), lease);
        let job_gate = gate.clone();
        let (started, entry) = sync_channel(0);
        let (exit, release) = sync_channel(0);
        let running = thread::spawn(move || {
            assert!(job_gate());
            started.send(()).unwrap();
            release.recv_timeout(Duration::from_secs(5)).unwrap();
            assert!(!job_gate());
        });
        entry.recv_timeout(Duration::from_secs(5)).unwrap();
        live.store(false, Ordering::Release);
        assert!(!gate());
        drop(gate);
        assert!(arbiter.claim(&[ForegroundInput]).is_err());
        exit.send(()).unwrap();
        running.join().unwrap();
        assert!(arbiter.claim(&[ForegroundInput]).is_ok());
    }
}
