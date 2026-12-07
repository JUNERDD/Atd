use crate::capabilities::{
    client::{Service, decode},
    shell_modules::ServiceConnectionChange,
};
use ai_win_relay::Endpoint;
use reqwest::Method;
use serde_json::json;
use std::{
    cell::{Cell, RefCell},
    sync::{
        Arc,
        mpsc::{self, Receiver, SyncSender},
    },
    time::{Duration, Instant},
};

use super::{idle, idle_policy::long_task_inhibits, power, sleep_guard::PowerRequestGuard};

const IDLE_REPORT: Duration = Duration::from_secs(60);
const RUN_POLL: Duration = Duration::from_secs(3);

struct Work {
    epoch: u64,
    transition: u64,
    idle_seconds: Option<f64>,
    endpoint: Endpoint,
}

struct Observation {
    epoch: u64,
    transition: u64,
    idle_failed: bool,
    active_runs: Option<u64>,
}

pub struct SystemActivity {
    service: Service,
    power: Option<power::Monitor>,
    transition: Cell<(bool, u64)>,
    connection: Cell<Option<u64>>,
    last_report: Cell<Option<Instant>>,
    last_check: Cell<Option<Instant>>,
    sleep_request: RefCell<Option<PowerRequestGuard>>,
    jobs: SyncSender<Work>,
    outcomes: Receiver<Observation>,
}

impl SystemActivity {
    pub fn new(service: Service, wake: Arc<dyn Fn() + Send + Sync>) -> Result<Self, String> {
        if let Err(error) = power::exit_ecoqos() {
            eprintln!("Atd power throttling: {error}");
        }
        let power = power::Monitor::open().ok();
        let (jobs, incoming) = mpsc::sync_channel::<Work>(1);
        let (results, outcomes) = mpsc::sync_channel(2);
        let api = service.clone();
        std::thread::Builder::new()
            .name("windows-system-activity".into())
            .spawn(move || {
                while let Ok(work) = incoming.recv() {
                    let ep = &work.endpoint;
                    let idle_failed = work.idle_seconds.is_some_and(|idle_seconds| {
                        !api.request(
                            ep,
                            Method::POST,
                            "/v1/system-activity",
                            Some(&json!({ "idleSeconds": idle_seconds })),
                        )
                        .is_ok_and(|response| response.status().is_success())
                    });
                    let active_runs = api
                        .request(ep, Method::GET, "/v1/status", None)
                        .and_then(decode)
                        .ok()
                        .and_then(|status| status["activeRuns"].as_u64());
                    if results
                        .send(Observation {
                            epoch: work.epoch,
                            transition: work.transition,
                            idle_failed,
                            active_runs,
                        })
                        .is_err()
                    {
                        break;
                    }
                    wake();
                }
            })
            .map_err(|error| error.to_string())?;
        Ok(Self {
            service,
            power,
            transition: Cell::new((false, 0)),
            connection: Cell::new(None),
            last_report: Cell::new(None),
            last_check: Cell::new(None),
            sleep_request: RefCell::new(None),
            jobs,
            outcomes,
        })
    }

    pub fn connection(&self, change: ServiceConnectionChange) {
        let next = match change {
            ServiceConnectionChange::Connected(epoch) => Some(epoch),
            ServiceConnectionChange::Disconnected(epoch)
                if self.connection.get() == Some(epoch) =>
            {
                None
            }
            _ => return,
        };
        self.connection.set(next);
        self.last_report.set(None);
        self.last_check.set(None);
        self.sleep_request.borrow_mut().take();
    }

    pub fn tick(&self) {
        let transition = self
            .power
            .as_ref()
            .map_or((false, 0), power::Monitor::state);
        if self.transition.replace(transition) != transition {
            self.last_report.set(None);
            self.last_check.set(None);
            self.sleep_request.borrow_mut().take();
        }
        let connected = self.connection.get();
        let suspended = transition.0;
        let mut guard = self.sleep_request.borrow_mut();
        for result in self.outcomes.try_iter() {
            if suspended || connected != Some(result.epoch) || result.transition != transition.1 {
                continue;
            }
            if result.idle_failed {
                self.last_report.set(None);
            }
            let current = guard.is_some();
            match (long_task_inhibits(current, result.active_runs), current) {
                (true, false) => *guard = PowerRequestGuard::acquire("Atd active tasks", true).ok(),
                (false, true) => {
                    guard.take();
                }
                _ => {}
            }
        }
        let (Some(epoch), Ok(endpoint)) = (connected, self.service.endpoint()) else {
            guard.take();
            return;
        };
        if suspended
            || self
                .last_check
                .get()
                .is_some_and(|last| last.elapsed() < RUN_POLL)
        {
            return;
        }
        let idle_seconds = self
            .last_report
            .get()
            .is_none_or(|last| last.elapsed() >= IDLE_REPORT)
            .then(idle::sample)
            .flatten();
        if self
            .jobs
            .try_send(Work {
                epoch,
                transition: transition.1,
                idle_seconds,
                endpoint,
            })
            .is_ok()
        {
            let now = Instant::now();
            self.last_check.set(Some(now));
            if idle_seconds.is_some() {
                self.last_report.set(Some(now));
            }
        }
    }

    pub fn shutdown(&self) {
        self.connection.set(None);
        self.sleep_request.borrow_mut().take();
    }
}
