use super::clock::Clock;
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};

pub(super) const RUN: u8 = 0;
pub(super) const PAUSE: u8 = 1;
pub(super) const STOP: u8 = 2;
pub(super) const CANCEL: u8 = 3;

#[derive(Clone, Copy, Default)]
pub(super) struct Command {
    pub mode: u8,
    pub epoch: u64,
    pub cut: Option<Duration>,
}

#[derive(Default)]
struct State {
    command: Command,
    clock: Clock,
    started: bool,
    last_action: Option<Instant>,
}

#[derive(Default)]
pub(super) struct Commands(Mutex<State>);

impl Commands {
    pub fn set(&self, mode: u8, at: Instant) {
        let mut state = self.0.lock().expect("Recording command");
        let current = state.command.mode;
        if current == mode || (current >= STOP && mode <= current) {
            return;
        }
        let at = state.last_action.map_or(at, |previous| at.max(previous));
        state.last_action = Some(at);
        if state.started {
            if mode == RUN {
                state.clock.resume(at);
            } else {
                state.clock.pause(at);
                let elapsed = state.clock.timeline(at);
                state.command.cut.get_or_insert(elapsed);
            }
        }
        state.command.mode = mode;
        state.command.epoch = state
            .command
            .epoch
            .checked_add(1)
            .expect("Recording command epoch");
    }

    /// The first native source readiness starts the clock. Accepted later resumes already
    /// advance it, even when the encoder has not yet reopened the source for that epoch.
    pub fn source_ready(&self, epoch: u64, at: Instant) -> Option<Duration> {
        let mut state = self.0.lock().expect("Recording command");
        if state.command.mode != RUN || state.command.epoch != epoch {
            return None;
        }
        if !state.started {
            state.started = true;
            state.last_action = Some(at);
            state.clock.resume(at);
        }
        Some(state.clock.timeline(at))
    }

    pub fn timeline(&self, now: Instant) -> Duration {
        self.0
            .lock()
            .expect("Recording command")
            .clock
            .timeline(now)
    }

    pub fn read(&self) -> Command {
        self.0.lock().expect("Recording command").command
    }

    /// The earliest unobserved cut belongs to the previous physical segment. Later
    /// user actions update the logical clock without changing that segment's cutoff.
    pub fn take_cut(&self) -> Command {
        let mut state = self.0.lock().expect("Recording command");
        let observed = state.command;
        state.command.cut = None;
        observed
    }

    pub fn running(&self, epoch: u64) -> bool {
        let current = self.read();
        current.mode == RUN && current.epoch == epoch
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pause_resume_before_a_busy_worker_observes_it_preserves_cut_and_active_time() {
        let begin = Instant::now();
        let commands = Commands::default();
        let old = commands.read().epoch;
        assert_eq!(commands.source_ready(old, begin), Some(Duration::ZERO));
        let pause = begin + Duration::from_millis(105);
        let resume = pause + Duration::from_millis(100);
        commands.set(PAUSE, pause);
        commands.set(RUN, resume);
        assert!(!commands.running(old));
        let newest = commands.take_cut();
        assert_eq!(newest.mode, RUN);
        assert_eq!(newest.cut, Some(Duration::from_millis(105)));
        assert!(commands.running(newest.epoch));
        assert_eq!(
            commands.source_ready(newest.epoch, resume + Duration::from_millis(1_101)),
            Some(Duration::from_millis(1_206))
        );
        assert!(commands.take_cut().cut.is_none());
    }

    #[test]
    fn stopping_after_unobserved_toggles_keeps_active_intervals_and_first_cut() {
        let commands = Commands::default();
        let start = Instant::now();
        commands.source_ready(0, start).unwrap();
        let set = |mode, millis| commands.set(mode, start + Duration::from_millis(millis));
        set(PAUSE, 100);
        set(PAUSE, 110);
        set(RUN, 150);
        set(RUN, 160);
        set(PAUSE, 170);
        set(RUN, 190);
        set(STOP, 220);
        set(RUN, 300);
        assert_eq!(commands.read().mode, STOP);
        assert_eq!(commands.take_cut().cut, Some(Duration::from_millis(100)));
        assert_eq!(
            commands.timeline(start + Duration::from_secs(2)),
            Duration::from_millis(150)
        );
        set(CANCEL, 400);
        assert_eq!(commands.read().mode, CANCEL);
    }

    #[test]
    fn clock_excludes_device_startup_but_counts_time_while_a_resume_reopens_devices() {
        let commands = Commands::default();
        let start = Instant::now();
        commands.set(PAUSE, start);
        commands.set(RUN, start + Duration::from_secs(2));
        let first = commands.read().epoch;
        assert_eq!(
            commands.source_ready(first, start + Duration::from_secs(4)),
            Some(Duration::ZERO)
        );
        commands.set(PAUSE, start + Duration::from_secs(5));
        assert_eq!(commands.take_cut().cut, Some(Duration::from_secs(1)));
        commands.set(RUN, start + Duration::from_secs(7));
        let resumed = commands.read().epoch;
        assert_eq!(
            commands.source_ready(resumed, start + Duration::from_secs(8)),
            Some(Duration::from_secs(2))
        );
    }
}
