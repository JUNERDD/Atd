use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{RecvTimeoutError, sync_channel},
    },
    time::{Duration, Instant},
};
use windows::Win32::Foundation::E_FAIL;
use windows_core::RuntimeType;
use windows_future::{AsyncOperationCompletedHandler, AsyncStatus, IAsyncOperation};

const CANCEL_POLL: Duration = Duration::from_millis(50);

#[derive(Debug)]
pub(crate) enum WaitError {
    Cancelled,
    TimedOut,
    Windows(windows::core::Error),
}

/// Awaits a WinRT `IAsyncOperation` using `SetCompleted` + `sync_channel` rather than polling
/// `Status()` in a sleep loop, while preserving `live` cancellation, deadline enforcement, and
/// `op.Cancel()`.
pub(crate) fn wait_operation<T: RuntimeType + 'static>(
    op: &IAsyncOperation<T>,
    live: &AtomicBool,
    timeout: Duration,
) -> Result<T, WaitError> {
    if !live.load(Ordering::Acquire) {
        let _ = op.Cancel();
        return Err(WaitError::Cancelled);
    }
    let initial = op.Status().map_err(WaitError::Windows)?;
    let status = if initial == AsyncStatus::Started {
        let (signal, completed) = sync_channel(1);
        let handler = AsyncOperationCompletedHandler::new(move |_, status| {
            let _ = signal.try_send(status);
            Ok(())
        });
        op.SetCompleted(&handler).map_err(WaitError::Windows)?;
        let deadline = Instant::now() + timeout;
        loop {
            if !live.load(Ordering::Acquire) {
                let _ = op.Cancel();
                return Err(WaitError::Cancelled);
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                let _ = op.Cancel();
                return Err(WaitError::TimedOut);
            }
            match completed.recv_timeout(remaining.min(CANCEL_POLL)) {
                Ok(status) => break status,
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => {
                    break op.Status().map_err(WaitError::Windows)?;
                }
            }
        }
    } else {
        initial
    };
    if !live.load(Ordering::Acquire) {
        let _ = op.Cancel();
        return Err(WaitError::Cancelled);
    }
    match status {
        AsyncStatus::Completed => op.GetResults().map_err(WaitError::Windows),
        AsyncStatus::Canceled => Err(WaitError::Cancelled),
        _ => Err(WaitError::Windows(
            op.GetResults()
                .err()
                .unwrap_or_else(|| windows::core::Error::from(E_FAIL)),
        )),
    }
}
