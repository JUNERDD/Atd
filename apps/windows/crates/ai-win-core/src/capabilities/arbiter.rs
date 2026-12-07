use std::{
    collections::BTreeSet,
    sync::{Arc, Mutex},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum DeviceResource {
    Dialog,
    ScreenCapture,
    Clipboard,
    ForegroundInput,
    Microphone,
}

#[derive(Debug, Clone, Default)]
pub struct DeviceArbiter(Arc<Mutex<BTreeSet<DeviceResource>>>);

#[derive(Debug)]
pub struct Lease {
    arbiter: DeviceArbiter,
    resources: BTreeSet<DeviceResource>,
}

impl DeviceArbiter {
    /// Claim all resources atomically. Captures and native modal panels mutually exclude one another.
    pub fn claim(&self, resources: &[DeviceResource]) -> Result<Lease, &'static str> {
        use DeviceResource::{Dialog, ScreenCapture};
        let resources: BTreeSet<_> = resources.iter().copied().collect();
        let mut held = self.0.lock().map_err(|_| "Arbiter unavailable")?;
        if !resources.is_disjoint(&held)
            || (held.contains(&Dialog) && resources.contains(&ScreenCapture))
            || (held.contains(&ScreenCapture) && resources.contains(&Dialog))
        {
            return Err("Device is busy");
        }
        held.extend(&resources);
        Ok(Lease {
            arbiter: self.clone(),
            resources,
        })
    }
    pub fn held(&self) -> Vec<DeviceResource> {
        self.0
            .lock()
            .map(|s| s.iter().copied().collect())
            .unwrap_or_default()
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        if let Ok(mut held) = self.arbiter.0.lock() {
            held.retain(|v| !self.resources.contains(v));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use DeviceResource::*;
    #[test]
    fn capture_excludes_dialogs_without_leaking_partial_claims() {
        let owner = DeviceArbiter::default();
        let capture = owner.claim(&[ScreenCapture]).unwrap();
        assert!(owner.claim(&[Clipboard, Dialog]).is_err());
        assert!(owner.claim(&[Clipboard]).is_ok());
        drop(capture);
        assert!(owner.claim(&[Dialog]).is_ok());
    }
}
