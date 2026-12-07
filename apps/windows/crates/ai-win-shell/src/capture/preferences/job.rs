use std::sync::{
    Arc, Mutex,
    mpsc::{self, Receiver},
};

/// The STA owns retirement. A dialog worker can observe caller cancellation directly
/// through the shared reply, without retaining any renderer or WebView object.
pub(super) struct Permit<R>(Arc<Mutex<Option<R>>>);

impl<R> Clone for Permit<R> {
    fn clone(&self) -> Self {
        Self(self.0.clone())
    }
}

impl<R> Permit<R> {
    pub(super) fn new(reply: R) -> Self {
        Self(Arc::new(Mutex::new(Some(reply))))
    }

    pub(super) fn active(&self, active: impl FnOnce(&R) -> bool) -> bool {
        self.0
            .lock()
            .ok()
            .is_some_and(|reply| reply.as_ref().is_some_and(active))
    }

    pub(super) fn take(&self) -> Option<R> {
        self.0.lock().ok()?.take()
    }
}

pub(super) fn start<R, L, T>(
    permit: Permit<R>,
    lease: L,
    wake: Arc<dyn Fn() + Send + Sync>,
    work: impl FnOnce(&Permit<R>) -> T + Send + 'static,
) -> std::io::Result<Receiver<T>>
where
    R: Send + 'static,
    L: Send + 'static,
    T: Send + 'static,
{
    let (send, receive) = mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("atd-save-location".into())
        .spawn(move || {
            // The worker releases its lease only after work has returned, including
            // destruction of the owned dialog and all of its STA COM resources.
            let _ = send.send(work(&permit));
            drop(lease);
            wake();
        })?;
    Ok(receive)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capabilities::surfaces::capture::preferences::store::{Kind, Store, Update};
    use ai_win_core::capabilities::arbiter::{DeviceArbiter, DeviceResource};
    use std::time::Duration;

    #[test]
    fn a_replaced_document_rejects_late_choice_and_worker_keeps_dialog_lease() {
        let files = tempfile::tempdir().unwrap();
        let prefs = files.path().join("preferences.json");
        let original = files.path().join("active");
        let late = files.path().join("closed");
        std::fs::create_dir(&original).unwrap();
        std::fs::create_dir(&late).unwrap();
        let store = Store::default()
            .update_location(
                Kind::Screenshot,
                Update::Remember(original.clone()),
                &prefs,
                || true,
            )
            .unwrap()
            .1
            .unwrap();

        let arbiter = DeviceArbiter::default();
        let lease = arbiter.claim(&[DeviceResource::Dialog]).unwrap();
        let permit = Permit::new(());
        let (entered, ready) = mpsc::channel();
        let (allow, pending) = mpsc::channel();
        let (woke, done) = mpsc::sync_channel(1);
        let outcome = start(
            permit.clone(),
            lease,
            Arc::new(move || {
                let _ = woke.try_send(());
            }),
            move |reply| {
                assert!(reply.active(|_| true));
                entered.send(()).unwrap();
                pending.recv().unwrap();
                late
            },
        )
        .unwrap();

        ready.recv_timeout(Duration::from_secs(2)).unwrap();
        assert_eq!(permit.take(), Some(()));
        assert!(arbiter.claim(&[DeviceResource::Dialog]).is_err());
        assert!(arbiter.claim(&[DeviceResource::ScreenCapture]).is_err());
        allow.send(()).unwrap();
        let source = outcome.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(
            store
                .update_location(Kind::Screenshot, Update::Remember(source), &prefs, || {
                    permit.active(|_| true)
                })
                .is_err()
        );
        assert_eq!(
            Store::load(Some(&prefs)).selected(Kind::Screenshot),
            Some(original)
        );
        done.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(arbiter.claim(&[DeviceResource::Dialog]).is_ok());
    }
}
