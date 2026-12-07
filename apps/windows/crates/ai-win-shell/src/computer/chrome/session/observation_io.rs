use super::super::super::super::browser::{self, selected_worker::Prepared};
use super::super::super::cdp_relay;
use super::super::targets::error;
use serde_json::Value;
use std::io;
use tokio::sync::oneshot;

pub(super) trait CaptureIo {
    type Worker;

    fn unlocked(&self) -> bool;
    fn prepare(&self) -> Result<Self::Worker, Value>;
    fn exchange(
        &self,
        worker: Self::Worker,
        conn: &str,
        receiver: oneshot::Receiver<Value>,
        dispatch: impl FnOnce(Value) -> io::Result<()>,
        stopped: &dyn Fn() -> bool,
    ) -> Result<Value, Value>;
}

pub(super) struct SelectedChrome;

impl CaptureIo for SelectedChrome {
    type Worker = Prepared;

    fn unlocked(&self) -> bool {
        browser::screen_unlocked()
    }

    fn prepare(&self) -> Result<Self::Worker, Value> {
        browser::selected_worker::prepare().map_err(|reason| error("targetUnavailable", &reason))
    }

    fn exchange(
        &self,
        worker: Self::Worker,
        conn: &str,
        receiver: oneshot::Receiver<Value>,
        dispatch: impl FnOnce(Value) -> io::Result<()>,
        stopped: &dyn Fn() -> bool,
    ) -> Result<Value, Value> {
        cdp_relay::exchange(
            worker,
            conn,
            cdp_relay::Command::Screenshot,
            receiver,
            dispatch,
            stopped,
        )
        .map_err(|_| {
            error(
                "targetUnavailable",
                "Chrome could not capture the authorized page.",
            )
        })
    }
}
