use serde_json::Value;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
    mpsc::{Receiver, TryRecvError},
};

pub(crate) enum DeliveryOutcome {
    Imported(Value),
    Saved,
    Discarded,
}

pub(super) type Outcome = Result<DeliveryOutcome, String>;

pub(crate) struct Receipt {
    live: Arc<AtomicBool>,
    result: Receiver<Outcome>,
}

impl Receipt {
    pub(super) fn new(live: Arc<AtomicBool>, result: Receiver<Outcome>) -> Self {
        Self { live, result }
    }

    pub(crate) fn cancel_flag(&self) -> std::sync::Weak<AtomicBool> {
        Arc::downgrade(&self.live)
    }

    pub(crate) fn poll(&self) -> Result<Option<DeliveryOutcome>, String> {
        match self.result.try_recv() {
            Ok(outcome) => outcome.map(Some),
            Err(TryRecvError::Empty) => Ok(None),
            Err(TryRecvError::Disconnected) => Err("Capture delivery expired.".into()),
        }
    }
}
impl Drop for Receipt {
    fn drop(&mut self) {
        self.live.store(false, Ordering::Release);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn abandoned_caller_revokes_copy_and_late_answer() {
        let live = Arc::new(AtomicBool::new(true));
        let (send, receive) = std::sync::mpsc::sync_channel(1);
        let receipt = Receipt::new(live.clone(), receive);
        assert!(matches!(receipt.poll(), Ok(None)));
        let click = receipt.cancel_flag();
        click.upgrade().unwrap().store(false, Ordering::Release);
        assert!(!live.load(Ordering::Acquire));
        drop(receipt);
        assert!(!live.load(Ordering::Acquire));
        assert!(send.send(Ok(DeliveryOutcome::Saved)).is_err());
    }

    #[test]
    fn reported_outcomes_distinguish_local_save_import_discard_and_failure() {
        let (send, receive) = std::sync::mpsc::sync_channel(1);
        let receipt = Receipt::new(Arc::new(AtomicBool::new(true)), receive);
        send.send(Ok(DeliveryOutcome::Saved)).unwrap();
        assert!(matches!(receipt.poll(), Ok(Some(DeliveryOutcome::Saved))));

        let file = serde_json::json!({"id":"synthetic-resource"});
        send.send(Ok(DeliveryOutcome::Imported(file.clone())))
            .unwrap();
        assert!(
            matches!(receipt.poll(), Ok(Some(DeliveryOutcome::Imported(actual))) if actual == file)
        );

        send.send(Ok(DeliveryOutcome::Discarded)).unwrap();
        assert!(matches!(
            receipt.poll(),
            Ok(Some(DeliveryOutcome::Discarded))
        ));

        send.send(Err("Synthetic save conflict".into())).unwrap();
        assert!(matches!(receipt.poll(), Err(error) if error == "Synthetic save conflict"));
    }
}
