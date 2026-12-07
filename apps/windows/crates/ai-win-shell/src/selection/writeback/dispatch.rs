use super::{PendingWrite, apply::apply};
use crate::capabilities::surfaces::selection::{
    Failure,
    target::{Target, foreground},
    worker::{Action, Answer},
    write_reply::complete,
};
use std::thread;

impl PendingWrite {
    pub(super) fn start(self, token: String) {
        let fallback = self.reply.clone();
        let task = thread::Builder::new()
            .name("windows-edit-delivery".into())
            .spawn(move || {
                let check = |check, budget| {
                    if !(self.gate)() {
                        return Err(Failure::Interrupted);
                    }
                    let target = Target::capture(foreground())?;
                    if target.identity != self.target.identity {
                        return Err(Failure::TargetChanged);
                    }
                    let pending = self.worker.submit_until(
                        target,
                        Action::RevalidateWrite {
                            token: token.clone(),
                            check,
                        },
                        self.gate.clone(),
                        budget,
                    )?;
                    match pending.wait()? {
                        Answer::WriteProgress(progress) => Ok(progress),
                        _ => Err(Failure::Protected),
                    }
                };
                let result = apply(self.text, self.typing, check);
                complete(&self.reply, result);
            });
        if task.is_err() {
            complete(&fallback, Err(Failure::Unavailable));
        }
    }
}
