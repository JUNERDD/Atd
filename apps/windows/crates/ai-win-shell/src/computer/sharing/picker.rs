use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::Duration,
};
use windows::{
    Graphics::Capture::{GraphicsCaptureItem, GraphicsCapturePicker, GraphicsCaptureSession},
    Win32::{Foundation::HWND, UI::Shell::IInitializeWithWindow},
    core::Interface,
};
use windows_future::{AsyncStatus, IAsyncOperation};

pub(crate) struct Selection {
    pub cancelled: Arc<AtomicBool>,
    pub reply: mpsc::SyncSender<Option<GraphicsCaptureItem>>,
}
pub(crate) struct Picker {
    op: IAsyncOperation<GraphicsCaptureItem>,
    selection: Selection,
    _picker: GraphicsCapturePicker,
}
impl Picker {
    pub fn start(owner: HWND, selection: Selection) -> Option<Self> {
        if owner.is_invalid()
            || !GraphicsCaptureSession::IsSupported().unwrap_or(false)
            || selection.cancelled.load(Ordering::Acquire)
        {
            return None;
        }
        let picker = GraphicsCapturePicker::new().ok()?;
        let init: IInitializeWithWindow = picker.cast().ok()?;
        // SAFETY: this is the real panel HWND on its UI STA. Only the system picker supplies items.
        unsafe { init.Initialize(owner).ok()? };
        let op = picker.PickSingleItemAsync().ok()?;
        Some(Self {
            op,
            selection,
            _picker: picker,
        })
    }
    pub fn tick(&self) -> bool {
        let cancelled = self.selection.cancelled.load(Ordering::Acquire);
        if cancelled {
            let _ = self.op.Cancel();
        }
        match self.op.Status() {
            Ok(AsyncStatus::Started) => false,
            Ok(AsyncStatus::Completed) if !cancelled => {
                let _ = self.selection.reply.try_send(self.op.GetResults().ok());
                true
            }
            Ok(AsyncStatus::Completed) if cancelled => {
                let _ = self.selection.reply.try_send(None);
                true
            }
            Ok(AsyncStatus::Canceled) => {
                let _ = self.selection.reply.try_send(None);
                true
            }
            // Dropping the reply reports an unavailable Windows picker to the coordinator.
            _ => true,
        }
    }
}
impl Drop for Picker {
    fn drop(&mut self) {
        let _ = self.op.Cancel();
        let _ = self.op.Close();
    }
}

pub(crate) fn select(
    queue: &mpsc::SyncSender<Selection>,
    wake: &dyn Fn(),
    stop: &dyn Fn() -> bool,
) -> Result<Option<GraphicsCaptureItem>, serde_json::Value> {
    let (tx, rx) = mpsc::sync_channel(1);
    let signal = Arc::new(AtomicBool::new(false));
    queue
        .try_send(Selection {
            cancelled: signal.clone(),
            reply: tx,
        })
        .map_err(|_| {
            super::super::utils::error("busy", "The screen picker is busy or unavailable.")
        })?;
    wake();
    loop {
        if stop() {
            signal.store(true, Ordering::Release);
            wake();
        }
        match rx.recv_timeout(Duration::from_millis(25)) {
            Ok(item) => return Ok(if stop() { None } else { item }),
            Err(mpsc::RecvTimeoutError::Disconnected) if stop() => return Ok(None),
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err(super::super::utils::error(
                    "targetUnavailable",
                    "The Windows screen picker or its owner is unavailable.",
                ));
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
    }
}
