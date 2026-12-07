use super::PendingWrite;
use crate::capabilities::surfaces::selection::{
    Failure, clipboard_paste,
    target::{Target, foreground},
    worker::{self, Action, Answer},
    write_reply::complete,
};
use std::thread;

impl PendingWrite {
    pub(super) fn start(self, token: String) {
        let fallback = self.reply.clone();
        let task = thread::Builder::new()
            .name("windows-text-paste".into())
            .spawn(move || {
                let _lease = self.lease;
                if !(self.gate)() {
                    complete(&self.reply, Err(Failure::Interrupted));
                    return;
                }
                let revalidate = |check, budget: std::time::Duration| {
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
                        budget.min(worker::TIMEOUT),
                    )?;
                    match pending.wait()? {
                        Answer::WriteProgress(progress) => Ok(progress),
                        _ => Err(Failure::Protected),
                    }
                };
                let result = clipboard_paste::write(
                    self.text,
                    self.typing,
                    self.target.identity,
                    self.gate.clone(),
                    self.collapse,
                    revalidate,
                );
                complete(&self.reply, result);
            });
        if task.is_err() {
            complete(&fallback, Err(Failure::Unavailable));
        }
    }
}
