use super::{App, Surface, Updater};
use std::{
    cell::Cell,
    time::{Duration, Instant},
};

pub(super) struct Pending {
    pub restart: bool,
    pub check: bool,
    pub evidence: std::cell::RefCell<Option<serde_json::Value>>,
    pub outcome: std::cell::RefCell<Option<(String, std::path::PathBuf)>>,
    asked: Cell<bool>,
    pub(super) done: Cell<bool>,
    deadline: Instant,
}
impl Pending {
    pub(super) fn new((restart, check): (bool, bool)) -> Self {
        Self {
            restart,
            check,
            evidence: Default::default(),
            outcome: Default::default(),
            asked: Cell::new(false),
            done: Cell::new(false),
            deadline: Instant::now() + Duration::from_secs(if check { 1200 } else { 180 }),
        }
    }
    pub(super) fn finish(&self, result: Result<(), String>) {
        if !self.done.replace(true) {
            let wait = result.is_ok();
            super::maintenance_cli::report(result, self.evidence.take(), self.outcome.take());
            if wait {
                super::maintenance_cli::wait_for_requester();
            }
        }
    }
    pub(super) fn before_handoff(&self) -> Result<(), String> {
        if self.done.get() || Instant::now() >= self.deadline {
            return Err("Pending update request expired.".into());
        }
        if self.check && self.evidence.borrow().is_none() {
            return Err("Missing authenticated mirror download receipt.".into());
        }
        Ok(())
    }
    pub(super) fn tick(&self, updater: &Updater, app: &App) -> Result<(), String> {
        if Instant::now() >= self.deadline {
            return Err("Timed out preparing the pending update.".into());
        }
        if updater.busy.get() {
            return Ok(());
        }
        if self.asked.get() {
            return Err("The pending update did not start.".into());
        }
        let client = updater
            .client
            .clone()
            .ok_or("Release updating is unavailable.")?;
        let target = updater
            .ready
            .borrow()
            .clone()
            .ok_or("No authenticated pending update.")?;
        if updater.service.endpoint().is_err() {
            return Ok(());
        }
        let panel = app
            .windows
            .get(&Surface::Panel)
            .ok_or("Missing Atd panel.")?;
        self.asked.set(true);
        if !updater.offer(panel.hwnd.get(), target, client, app.language.get()) {
            return Err("Update cancelled.".into());
        }
        Ok(())
    }
}
