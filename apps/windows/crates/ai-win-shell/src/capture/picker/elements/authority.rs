use super::DENIED;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use windows::{
    Foundation::TypedEventHandler,
    Graphics::Capture::GraphicsCaptureItem,
    Security::Authorization::AppCapabilityAccess::{
        AppCapability, AppCapabilityAccessChangedEventArgs, AppCapabilityAccessStatus,
    },
    core::{HSTRING, IInspectable},
};

pub(super) struct Access {
    capability: AppCapability,
    changed: i64,
}

impl Access {
    /// Check without prompting. The caller already obtained the explicit system WGC consent.
    pub(super) fn watch(live: &Arc<AtomicBool>) -> Result<Self, String> {
        let capability = AppCapability::Create(&HSTRING::from("graphicsCaptureProgrammatic"))
            .map_err(|_| DENIED)?;
        let revoked = live.clone();
        let changed = capability
            .AccessChanged(&TypedEventHandler::<
                AppCapability,
                AppCapabilityAccessChangedEventArgs,
            >::new(move |_, _| {
                revoked.store(false, Ordering::Release);
                Ok(())
            }))
            .map_err(|_| DENIED)?;
        let access = Self {
            capability,
            changed,
        };
        access
            .allowed()
            .then_some(access)
            .ok_or_else(|| DENIED.into())
    }

    pub(super) fn allowed(&self) -> bool {
        self.capability.CheckAccess().ok() == Some(AppCapabilityAccessStatus::Allowed)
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
            .map_err(|_| DENIED)?;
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
