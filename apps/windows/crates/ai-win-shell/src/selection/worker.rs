use super::{
    Failure,
    monitor::Gesture,
    target::Target,
    uia_engine::Engine,
    uia_reader::Mta,
    write_target::{Check, Mode, Offer, PressField, Progress},
};
use ai_win_core::capabilities::arbiter::DeviceArbiter;
use std::{
    cell::Cell,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, SyncSender, TryRecvError, sync_channel},
    },
    thread,
    time::{Duration, Instant},
};

pub(super) type Gate = Arc<dyn Fn() -> bool + Send + Sync>;
pub(super) const TIMEOUT: Duration = Duration::from_millis(750);

pub(super) enum Action {
    Probe {
        permission: Gate,
    },
    ProbeToolbar(Gesture),
    CaptureToolbar(u64),
    RevalidateWrite {
        token: String,
        check: Check,
    },
    Summon {
        selection_wanted: bool,
    },
    PrepareFocusedWrite {
        mode: Mode,
        press: Arc<PressField>,
    },
    PrepareWrite {
        token: String,
        mode: Mode,
        focused: bool,
    },
    Read {
        reservation: Option<u64>,
        limit: usize,
    },
}

pub(super) enum Answer {
    Reserved(u64),
    Text(String),
    Summoned {
        capture: std::result::Result<String, Failure>,
        write: Option<Offer>,
    },
    Toolbar {
        proof: u64,
        cell_deadline: Option<Instant>,
    },
    Cells(String),
    WriteReady,
    WriteTarget(String),
    WriteProgress(Progress),
}

type Result = std::result::Result<Answer, Failure>;

pub(super) struct Request {
    pub(super) target: Target,
    gate: Gate,
    deadline: Instant,
    cancel: Arc<AtomicBool>,
    closed: Arc<AtomicBool>,
    track_input: bool,
    copy_watch: Option<Gate>,
    copying: Cell<bool>,
}

impl Request {
    pub(super) fn remaining(&self) -> Duration {
        self.deadline.saturating_duration_since(Instant::now())
    }

    pub(super) fn arm_copy(&self) -> std::result::Result<(), Failure> {
        self.live()?;
        if !self.copy_uninterrupted() {
            return Err(Failure::Interrupted);
        }
        self.copying.set(true);
        Ok(())
    }

    pub(super) fn copy_uninterrupted(&self) -> bool {
        self.copy_watch.as_ref().is_some_and(|watch| watch())
    }

    pub(super) fn live(&self) -> std::result::Result<(), Failure> {
        if self.cancel.load(Ordering::Acquire)
            || self.closed.load(Ordering::Acquire)
            || !(self.gate)()
            || Instant::now() >= self.deadline
        {
            return Err(Failure::Interrupted);
        }
        if self.copying.get() && !self.copy_uninterrupted() {
            return Err(Failure::Interrupted);
        }
        self.target.verify(self.track_input && !self.copying.get())
    }
}

struct Job {
    request: Request,
    action: Action,
    result: SyncSender<Result>,
}

#[derive(Clone)]
pub(super) struct Worker {
    jobs: SyncSender<Job>,
    busy: Arc<AtomicBool>,
    closed: Arc<AtomicBool>,
}

impl Worker {
    pub(super) fn start(
        wake: Arc<dyn Fn() + Send + Sync>,
        relay: Arc<ai_win_relay::RelayState>,
        devices: DeviceArbiter,
    ) -> Option<Self> {
        let (jobs, receive) = sync_channel::<Job>(1);
        let (ready, started) = sync_channel(1);
        let busy = Arc::new(AtomicBool::new(false));
        let working = busy.clone();
        let closed = Arc::new(AtomicBool::new(false));
        let exit = closed.clone();
        thread::Builder::new()
            .name("windows-selection".into())
            .spawn(move || {
                let _exit = WorkerExit(exit);
                // The UIA engine must release its COM interfaces before the MTA guard is dropped.
                let Ok(_apartment) = Mta::enter() else {
                    return;
                };
                let Ok(mut engine) = Engine::open(relay, devices) else {
                    return;
                };
                if ready.send(()).is_err() {
                    return;
                }
                loop {
                    let job = match receive.recv_timeout(Duration::from_secs(1)) {
                        Ok(job) => job,
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                            engine.reap();
                            continue;
                        }
                        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                    };
                    let request = &job.request;
                    let answer = request.live().and_then(|()| match job.action {
                        Action::RevalidateWrite { token, check } => engine
                            .revalidate_write(request, &token, check)
                            .map(Answer::WriteProgress),
                        Action::ProbeToolbar(gesture) => engine.probe_toolbar(request, gesture),
                        Action::CaptureToolbar(gesture) => engine.capture_toolbar(request, gesture),
                        Action::Probe { permission } => {
                            engine.probe(request, permission).map(Answer::Reserved)
                        }
                        Action::Summon { selection_wanted } => {
                            engine.summon(request, selection_wanted)
                        }
                        Action::PrepareFocusedWrite { mode, press } => engine
                            .prepare_focused_write(request, mode, press)
                            .map(Answer::WriteTarget),
                        Action::PrepareWrite {
                            token,
                            mode,
                            focused,
                        } => engine
                            .prepare_write(request, &token, mode, focused)
                            .map(|()| Answer::WriteReady),
                        Action::Read { reservation, limit } => {
                            engine.read(request, reservation, limit).map(Answer::Text)
                        }
                    });
                    let final_answer = answer.and_then(|answer| request.live().map(|()| answer));
                    drop(job.request);
                    working.store(false, Ordering::Release);
                    let _ = job.result.send(final_answer);
                    wake();
                }
            })
            .ok()?;
        started.recv_timeout(TIMEOUT).ok()?;
        Some(Self { jobs, busy, closed })
    }

    pub(super) fn submit(
        &self,
        target: Target,
        action: Action,
        gate: Gate,
    ) -> std::result::Result<Pending, Failure> {
        self.submit_until(target, action, gate, TIMEOUT)
    }

    pub(super) fn submit_until(
        &self,
        target: Target,
        action: Action,
        gate: Gate,
        budget: Duration,
    ) -> std::result::Result<Pending, Failure> {
        if budget.is_zero() {
            return Err(Failure::Interrupted);
        }
        if self.closed.load(Ordering::Acquire) {
            return Err(Failure::Unavailable);
        }
        self.busy
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| Failure::Busy)?;
        let deadline = Instant::now() + budget;
        let cancel = Arc::new(AtomicBool::new(false));
        let request = Request {
            target,
            deadline,
            gate: gate.clone(),
            cancel: cancel.clone(),
            closed: self.closed.clone(),
            track_input: !matches!(&action, Action::ProbeToolbar(_)),
            copy_watch: matches!(
                &action,
                Action::Read { .. }
                    | Action::Summon {
                        selection_wanted: true
                    }
                    | Action::CaptureToolbar(_)
            )
            .then(crate::capabilities::surfaces::hotkeys::input_watch)
            .flatten()
            .map(|watch| Arc::new(watch) as Gate),
            copying: Cell::new(false),
        };
        let (result, receive) = sync_channel(1);
        if self
            .jobs
            .try_send(Job {
                request,
                action,
                result,
            })
            .is_err()
        {
            self.busy.store(false, Ordering::Release);
            return Err(Failure::Unavailable);
        }
        Ok(Pending {
            receive,
            cancel,
            deadline,
            gate,
        })
    }

    pub(super) fn ready(&self) -> bool {
        !self.closed.load(Ordering::Acquire)
    }

    pub(super) fn close(&self) {
        self.closed.store(true, Ordering::Release);
    }
}

struct WorkerExit(Arc<AtomicBool>);

impl Drop for WorkerExit {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}

pub(super) struct Pending {
    receive: Receiver<Result>,
    cancel: Arc<AtomicBool>,
    deadline: Instant,
    gate: Gate,
}

impl Pending {
    pub(super) fn poll(&self) -> Option<Result> {
        if !(self.gate)() || Instant::now() >= self.deadline {
            self.cancel.store(true, Ordering::Release);
            return Some(Err(Failure::Interrupted));
        }
        match self.receive.try_recv() {
            Ok(result) => Some(result),
            Err(TryRecvError::Empty) => None,
            Err(TryRecvError::Disconnected) => Some(Err(Failure::Unavailable)),
        }
    }

    pub(super) fn wait(self) -> Result {
        loop {
            if let Some(answer) = self.poll() {
                return answer;
            }
            let wait = Duration::from_millis(16)
                .min(self.deadline.saturating_duration_since(Instant::now()));
            match self.receive.recv_timeout(wait) {
                Ok(result) if (self.gate)() && Instant::now() < self.deadline => return result,
                Ok(_) => return Err(Failure::Interrupted),
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    return Err(Failure::Unavailable);
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            }
        }
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Release);
    }
}

#[cfg(test)]
mod tests;
