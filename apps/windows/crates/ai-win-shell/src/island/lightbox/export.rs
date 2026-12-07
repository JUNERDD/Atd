use crate::app::module_windows::capture_delivery::{DeliveryOutcome, Receipt};
use std::{cell::Cell, rc::Rc, sync::atomic::Ordering};

#[derive(Default)]
pub(super) enum Export {
    #[default]
    Ready,
    Saving {
        receipt: Receipt,
        cancelled: Rc<Cell<bool>>,
        choose_path: bool,
    },
    Saved,
    Cancelled {
        choose_path: bool,
    },
    Failed(Option<String>),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Status<'a> {
    Ready,
    Saving,
    Saved,
    Cancelled { choose_path: bool },
    Failed(Option<&'a str>),
}

impl Export {
    pub(super) fn status(&self) -> Status<'_> {
        match self {
            Self::Ready => Status::Ready,
            Self::Saving { .. } => Status::Saving,
            Self::Saved => Status::Saved,
            Self::Cancelled { choose_path } => Status::Cancelled {
                choose_path: *choose_path,
            },
            Self::Failed(error) => Status::Failed(error.as_deref()),
        }
    }

    pub(super) fn activate(&mut self, start: impl FnOnce(bool) -> Result<Receipt, String>) {
        let choose_path = match self {
            Self::Saving { choose_path, .. } => {
                *self = Self::Cancelled {
                    choose_path: *choose_path,
                };
                return;
            }
            Self::Saved | Self::Failed(_) => true,
            Self::Cancelled { choose_path } => *choose_path,
            Self::Ready => false,
        };
        *self = match start(choose_path) {
            Ok(receipt) => Self::Saving {
                receipt,
                cancelled: Rc::default(),
                choose_path,
            },
            Err(_) => Self::Failed(None),
        };
    }

    pub(super) fn cancellation(&self) -> Option<impl FnOnce() + 'static> {
        let Self::Saving {
            receipt, cancelled, ..
        } = self
        else {
            return None;
        };
        let live = receipt.cancel_flag();
        let cancelled = cancelled.clone();
        Some(move || {
            cancelled.set(true);
            if let Some(live) = live.upgrade() {
                live.store(false, Ordering::Release);
            }
        })
    }

    pub(super) fn refresh(&mut self) -> bool {
        let Self::Saving {
            receipt,
            cancelled,
            choose_path,
        } = self
        else {
            return false;
        };
        let Some(next) = Self::completed(receipt.poll(), *choose_path, cancelled.get()) else {
            return false;
        };
        *self = next;
        true
    }

    fn completed(
        result: Result<Option<DeliveryOutcome>, String>,
        choose_path: bool,
        cancelled: bool,
    ) -> Option<Self> {
        Some(match result {
            Ok(Some(DeliveryOutcome::Saved)) => Self::Saved,
            _ if cancelled => Self::Cancelled { choose_path },
            Ok(Some(DeliveryOutcome::Discarded)) => Self::Cancelled { choose_path },
            Ok(None) => return None,
            Ok(Some(DeliveryOutcome::Imported(_))) => Self::Failed(None),
            Err(error) => Self::Failed(Some(error)),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requires_persisted_file_for_success_and_retries_failure_in_the_picker() {
        let mut export = Export::Ready;
        export.activate(|picker| {
            assert!(!picker);
            Err("directory removed".into())
        });
        assert_eq!(export.status(), Status::Failed(None));
        export.activate(|picker| {
            assert!(picker);
            Err("picker unavailable".into())
        });
        assert!(Export::completed(Ok(None), false, false).is_none());
        assert_eq!(
            Export::completed(Ok(Some(DeliveryOutcome::Saved)), false, true)
                .unwrap()
                .status(),
            Status::Saved
        );
        assert_eq!(
            Export::completed(Ok(Some(DeliveryOutcome::Discarded)), true, false)
                .unwrap()
                .status(),
            Status::Cancelled { choose_path: true }
        );
    }
    #[test]
    fn acknowledged_cancel_overrides_a_closed_receipt_but_preserves_a_committed_file() {
        assert_eq!(
            Export::completed(Err("Capture delivery expired.".into()), false, true)
                .unwrap()
                .status(),
            Status::Cancelled { choose_path: false }
        );
        assert_eq!(
            Export::completed(Err("Cannot save to this folder.".into()), false, false)
                .unwrap()
                .status(),
            Status::Failed(Some("Cannot save to this folder."))
        );
    }
}
