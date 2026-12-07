use super::super::{
    Failure, worker,
    write_target::{Check, Progress},
};
use std::{
    thread,
    time::{Duration, Instant},
};

const MAX_TRANSACTION: Duration = Duration::from_secs(3);
const APPLY_WAIT: Duration = Duration::from_millis(650);

pub(in crate::capabilities::surfaces::selection) fn apply(
    text: String,
    typing: bool,
    check: impl Fn(Check, Duration) -> Result<Progress, Failure>,
) -> Result<(), Failure> {
    let Progress::Prepared(plan) = check(Check::Preflight(text), worker::TIMEOUT)? else {
        return Err(Failure::Protected);
    };
    let deadline = Instant::now() + MAX_TRANSACTION;
    for (index, part) in plan.chunks(typing).into_iter().enumerate() {
        let budget = deadline.saturating_duration_since(Instant::now());
        if budget.is_zero() {
            return Err(Failure::Interrupted);
        }
        match check(Check::Deliver(part.into()), budget.min(worker::TIMEOUT)) {
            Ok(Progress::Sent) => {}
            Ok(Progress::Refused(failure)) if index == 0 => return Err(failure),
            // A lost worker response may follow a native delivery. Never attempt that part again
            // or advance to the next part without observing exactly what the target applied.
            _ => return Err(Failure::Interrupted),
        }
        await_application(deadline, &check)?;
    }
    Ok(())
}

fn await_application(
    deadline: Instant,
    check: &impl Fn(Check, Duration) -> Result<Progress, Failure>,
) -> Result<(), Failure> {
    let expires = (Instant::now() + APPLY_WAIT).min(deadline);
    loop {
        let remaining = expires.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(Failure::Interrupted);
        }
        match check(Check::After, remaining) {
            Ok(Progress::Applied) => return Ok(()),
            Ok(Progress::Pending) => thread::sleep(Duration::from_millis(16)),
            _ => return Err(Failure::Interrupted),
        }
    }
}
