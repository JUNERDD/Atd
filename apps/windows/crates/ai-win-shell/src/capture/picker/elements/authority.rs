use super::{
    UNSUPPORTED,
    access::{self, Unavailable},
};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use windows::{
    Foundation::TypedEventHandler,
    Graphics::Capture::GraphicsCaptureItem,
    Security::Authorization::AppCapabilityAccess::{
        AppCapability, AppCapabilityAccessChangedEventArgs,
    },
    core::IInspectable,
};

static COLLECTING: AtomicBool = AtomicBool::new(false);

pub(super) struct Reservation;
impl Reservation {
    pub(super) fn begin() -> Result<Self, String> {
        COLLECTING
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| Self)
            .map_err(|_| UNSUPPORTED.into())
    }
}
impl Drop for Reservation {
    fn drop(&mut self) {
        COLLECTING.store(false, Ordering::Release);
    }
}

pub(super) struct Access {
    capability: AppCapability,
    changed: i64,
}

impl Access {
    /// Check without prompting. The caller already obtained the explicit system WGC consent.
    pub(super) fn watch(
        capability: AppCapability,
        live: &Arc<AtomicBool>,
    ) -> Result<Self, Unavailable> {
        let revoked = live.clone();
        let changed = capability
            .AccessChanged(&TypedEventHandler::<
                AppCapability,
                AppCapabilityAccessChangedEventArgs,
            >::new(move |_, _| {
                revoked.store(false, Ordering::Release);
                Ok(())
            }))
            .map_err(|_| Unavailable::Unverified)?;
        let access = Self {
            capability,
            changed,
        };
        access.recheck()?;
        Ok(access)
    }

    pub(super) fn allowed(&self) -> bool {
        self.recheck().is_ok()
    }

    pub(super) fn recheck(&self) -> Result<(), Unavailable> {
        access::require_allowed(&self.capability)
    }
}

impl Drop for Access {
    fn drop(&mut self) {
        let _ = self.capability.RemoveAccessChanged(self.changed);
    }
}

pub(super) struct ItemClosed {
    item: GraphicsCaptureItem,
    closed: i64,
}

impl ItemClosed {
    pub(super) fn watch(
        item: &GraphicsCaptureItem,
        live: &Arc<AtomicBool>,
    ) -> Result<Self, String> {
        let revoked = live.clone();
        let closed = item
            .Closed(
                &TypedEventHandler::<GraphicsCaptureItem, IInspectable>::new(move |_, _| {
                    revoked.store(false, Ordering::Release);
                    Ok(())
                }),
            )
            .map_err(|_| UNSUPPORTED)?;
        Ok(Self {
            item: item.clone(),
            closed,
        })
    }
}

impl Drop for ItemClosed {
    fn drop(&mut self) {
        let _ = self.item.RemoveClosed(self.closed);
    }
}
