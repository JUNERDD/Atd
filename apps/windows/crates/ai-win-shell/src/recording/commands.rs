use std::{sync::Mutex, time::Instant};

pub(super) const RUN: u8 = 0;
pub(super) const PAUSE: u8 = 1;
pub(super) const STOP: u8 = 2;
pub(super) const CANCEL: u8 = 3;

#[derive(Clone, Copy, Default)]
pub(super) struct Command {
    pub mode: u8,
    pub epoch: u64,
    pub cut: Option<Instant>,
}

#[derive(Default)]
pub(super) struct Commands(Mutex<Command>);

impl Commands {
    pub fn set(&self, mode: u8, at: Instant) {
        let mut current = self.0.lock().expect("Recording command");
        if current.mode == mode || (current.mode >= STOP && mode <= current.mode) {
            return;
        }
        current.mode = mode;
        current.epoch = current
            .epoch
            .checked_add(1)
            .expect("Recording command epoch");
        if mode != RUN {
            current.cut.get_or_insert(at);
        }
    }

    pub fn read(&self) -> Command {
        *self.0.lock().expect("Recording command")
    }

    pub fn take_cut(&self) -> Command {
        let mut current = self.0.lock().expect("Recording command");
        let observed = *current;
        current.cut = None;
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
    use std::time::Duration;

    #[test]
    fn pause_resume_before_a_busy_worker_observes_it_still_cuts_the_old_segment() {
        let begin = Instant::now();
        let commands = Commands::default();
        let old = commands.read().epoch;
        let pause = begin + Duration::from_millis(200);
        commands.set(PAUSE, pause);
        commands.set(RUN, begin + Duration::from_secs(2));
        assert!(!commands.running(old));
        let newest = commands.take_cut();
        assert_eq!(newest.mode, RUN);
        assert_eq!(newest.cut, Some(pause));
        assert!(commands.running(newest.epoch));
        assert!(commands.take_cut().cut.is_none());
    }

    #[test]
    fn stopping_while_paused_preserves_the_first_end_and_cannot_restart() {
        let commands = Commands::default();
        let pause = Instant::now();
        commands.set(PAUSE, pause);
        commands.set(STOP, pause + Duration::from_millis(500));
        commands.set(RUN, pause + Duration::from_secs(1));
        assert_eq!(commands.read().mode, STOP);
        assert_eq!(commands.take_cut().cut, Some(pause));
        commands.set(CANCEL, pause + Duration::from_secs(2));
        assert_eq!(commands.read().mode, CANCEL);
    }
}
