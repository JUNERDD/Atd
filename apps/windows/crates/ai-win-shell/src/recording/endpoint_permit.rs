use std::sync::{
    Mutex, OnceLock,
    atomic::{AtomicUsize, Ordering},
};

const MAX_DRIVERS: usize = 8;

#[derive(Clone, Eq, PartialEq)]
pub(super) enum Key {
    ProcessLoopback,
    Device(String),
}

#[derive(Default)]
pub(super) struct Reservations(Mutex<Vec<Key>>);

impl Reservations {
    pub fn acquire(&self, key: Key) -> Option<Permit<'_>> {
        let mut active = self.0.lock().ok()?;
        if active.len() >= MAX_DRIVERS || active.contains(&key) {
            return None;
        }
        active.push(key.clone());
        Some(Permit { active: self, key })
    }
}

pub(super) struct Permit<'a> {
    active: &'a Reservations,
    key: Key,
}

impl Drop for Permit<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = self.active.0.lock() {
            active.retain(|key| key != &self.key);
        }
    }
}

pub(super) fn acquire(key: Key) -> Option<Permit<'static>> {
    static RESERVATIONS: OnceLock<Reservations> = OnceLock::new();
    RESERVATIONS.get_or_init(Reservations::default).acquire(key)
}

static ACTIVE_THREADS: AtomicUsize = AtomicUsize::new(0);

pub(super) struct DriverTicket;

impl DriverTicket {
    pub fn acquire() -> Option<Self> {
        ACTIVE_THREADS
            .try_update(Ordering::AcqRel, Ordering::Acquire, |count| {
                (count < 4).then_some(count + 1)
            })
            .ok()
            .map(|_| Self)
    }
}

impl Drop for DriverTicket {
    fn drop(&mut self) {
        ACTIVE_THREADS.fetch_sub(1, Ordering::AcqRel);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::mpsc::sync_channel, thread};

    #[test]
    fn cancelled_slow_endpoint_keeps_ownership_until_the_driver_returns() {
        let endpoints = Reservations::default();
        let original = Key::Device("fixture mic".into());
        let different = Key::Device("other fixture mic".into());
        thread::scope(|scope| {
            let (ready, started) = sync_channel(1);
            let (release, blocked) = sync_channel::<()>(1);
            let (cancel, cancelled) = sync_channel::<()>(1);
            let pool = &endpoints;
            let slow = original.clone();
            let driver = scope.spawn(move || {
                let _owned = pool.acquire(slow).unwrap();
                ready.send(()).unwrap();
                cancelled.recv().unwrap();
                blocked.recv().unwrap();
            });
            started.recv().unwrap();
            cancel.send(()).unwrap();
            assert!(endpoints.acquire(original.clone()).is_none());
            assert!(endpoints.acquire(different).is_some());
            release.send(()).unwrap();
            driver.join().unwrap();
        });
        assert!(endpoints.acquire(original).is_some());
    }
}
