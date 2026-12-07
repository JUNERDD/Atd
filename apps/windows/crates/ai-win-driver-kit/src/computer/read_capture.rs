//! Shared physical screen-capture device lease and read-admission guard.

use ai_win_core::capabilities::arbiter::{DeviceArbiter, DeviceResource, Lease};
use std::{
    fmt,
    sync::{
        Arc, Weak,
        atomic::{AtomicBool, Ordering},
    },
    time::Instant,
};

pub type Current = Arc<dyn Fn() -> bool + Send + Sync>;

struct Held {
    _lease: Lease,
    task: String,
    run: String,
    expires: Instant,
    active: AtomicBool,
    reading: AtomicBool,
}

pub struct SharedCapture(Arc<Held>);

impl fmt::Debug for SharedCapture {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SharedCapture")
            .field("task", &self.0.task)
            .field("run", &self.0.run)
            .field("reading", &self.reading())
            .finish()
    }
}

impl SharedCapture {
    pub fn new(lease: Lease, task: String, run: String, expires: Instant) -> Self {
        Self(Arc::new(Held {
            _lease: lease,
            task,
            run,
            expires,
            active: AtomicBool::new(true),
            reading: AtomicBool::new(false),
        }))
    }

    pub fn reading(&self) -> bool {
        self.0.reading.load(Ordering::Acquire)
    }

    pub fn scope(&self, source_live: Current) -> ReadScope {
        ReadScope(Scope::Shared {
            owner: Arc::downgrade(&self.0),
            source_live,
        })
    }
}

impl Drop for SharedCapture {
    fn drop(&mut self) {
        self.0.active.store(false, Ordering::Release);
    }
}

#[derive(Clone)]
enum Scope {
    Independent(DeviceArbiter),
    Shared {
        owner: Weak<Held>,
        source_live: Current,
    },
}

/// Used only by the monitor and inference-boundary reads of independently authorized targets.
/// A queued frame may retain this weak scope but cannot keep the physical device occupied.
#[derive(Clone)]
pub struct ReadScope(Scope);

impl fmt::Debug for ReadScope {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ReadScope")
            .field("current", &self.current())
            .finish()
    }
}

impl ReadScope {
    pub fn independent(devices: &DeviceArbiter) -> Self {
        Self(Scope::Independent(devices.clone()))
    }

    pub fn current(&self) -> bool {
        match &self.0 {
            Scope::Independent(_) => true,
            Scope::Shared { owner, source_live } => owner.upgrade().is_some_and(|held| {
                held.active.load(Ordering::Acquire)
                    && Instant::now() < held.expires
                    && source_live()
            }),
        }
    }

    pub fn claim(&self, task: &str, run: &str) -> Result<ReadLease, &'static str> {
        let held = match &self.0 {
            Scope::Independent(devices) => {
                return devices
                    .claim(&[DeviceResource::ScreenCapture])
                    .map(ReadLease::from);
            }
            Scope::Shared { owner, .. } => owner.upgrade().ok_or("Screen sharing ended")?,
        };
        if held.task != task || held.run != run || !self.current() {
            return Err("This sharing session cannot admit the requested read");
        }
        held.reading
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| "Another capture is running or stopping")?;
        let lease = ReadLease {
            _independent: None,
            shared: Some(held),
        };
        if !self.current() {
            return Err("Screen sharing ended");
        }
        Ok(lease)
    }

    pub fn guard(&self, source: Current) -> Current {
        let scope = self.clone();
        Arc::new(move || scope.current() && source())
    }
}

/// Lives through the actual native call or the Chrome capture's authenticated stop receipt.
/// Holding this claim after clearing Sharing cannot authorize another read on the old session.
pub struct ReadLease {
    _independent: Option<Lease>,
    shared: Option<Arc<Held>>,
}

impl fmt::Debug for ReadLease {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ReadLease")
            .field("is_shared", &self.shared.is_some())
            .finish()
    }
}

impl From<Lease> for ReadLease {
    fn from(lease: Lease) -> Self {
        Self {
            _independent: Some(lease),
            shared: None,
        }
    }
}

impl Drop for ReadLease {
    fn drop(&mut self) {
        if let Some(held) = &self.shared {
            held.reading.store(false, Ordering::Release);
        }
    }
}
