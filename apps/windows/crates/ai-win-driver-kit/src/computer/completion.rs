//! Bounded driver request/cancellation completion state machine.

use crate::{DriverAck, DriverFailure, DriverOutgoing, DriverRefusalCode, DriverResult};
use std::{
    sync::mpsc,
    time::{Duration, Instant},
};

pub type Reply = Result<DriverResult, DriverFailure>;

#[derive(Debug)]
pub enum Completion {
    Settled(Reply),
    TerminateWorker(Reply),
}

pub fn wait(
    replies: &mpsc::Receiver<DriverOutgoing>,
    original: i64,
    writing: bool,
    stop: &dyn Fn() -> bool,
    cancel: impl FnOnce() -> Option<i64>,
) -> Completion {
    let mut send = Some(cancel);
    let mut cancel_id = None;
    let mut until = None;
    let mut acknowledged = false;
    let mut result = None;
    let refusal = || DriverFailure::new(DriverRefusalCode::Cancelled, "The request was stopped.");
    loop {
        if stop()
            && let Some(send) = send.take()
        {
            cancel_id = send();
            until = Some(Instant::now() + Duration::from_millis(500));
            if cancel_id.is_none() {
                break;
            }
        }
        if until.is_some_and(|end| Instant::now() >= end) {
            break;
        }
        match replies.recv_timeout(Duration::from_millis(10)) {
            Ok(DriverOutgoing::Response { response }) if response.id == original => {
                result = Some(match (response.result, response.failure) {
                    (Some(result), None) => Ok(result),
                    (None, Some(failure)) => Err(failure),
                    _ => break,
                });
            }
            Ok(DriverOutgoing::Response { response })
                if Some(response.id) == cancel_id
                    && response.failure.is_none()
                    && matches!(
                        response.result,
                        Some(DriverResult::Cancel(DriverAck { ok: true }))
                    ) =>
            {
                acknowledged = true;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            _ => break,
        }
        if (until.is_none() || acknowledged)
            && let Some(reply) = result.take()
        {
            return Completion::Settled(if until.is_some() && !writing {
                Err(refusal())
            } else {
                reply
            });
        }
    }
    if writing && let Some(reply) = result {
        return Completion::TerminateWorker(reply);
    }
    let failure = if until.is_some() {
        refusal()
    } else {
        DriverFailure::new(
            DriverRefusalCode::CapabilityUnavailable,
            "The Windows driver stopped or is unavailable.",
        )
    };
    Completion::TerminateWorker(Err(failure.dispatched(writing)))
}
