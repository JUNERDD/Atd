use super::{
    broker::{self, Broker},
    process::{self, Process},
    service_link,
};
use ai_win_core::supervisor::policy::SupervisorPolicy;
use ai_win_relay::{Endpoint, RelayState};
use reqwest::blocking::Client;
use std::{
    env,
    path::{Path, PathBuf},
    sync::{Arc, mpsc},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

#[derive(Clone)]
pub struct ServiceHealth(Arc<std::sync::Mutex<Snapshot>>, Arc<RelayState>);
#[derive(Clone)]
pub struct Snapshot {
    pub state: &'static str,
    pub code: Option<&'static str>,
    pub summary: Option<String>,
}
impl ServiceHealth {
    fn write(&self, state: &'static str, code: Option<&'static str>, summary: Option<String>) {
        use ai_win_relay::ServiceUnavailable;
        if let Some(code) = code {
            let failure = match code {
                "service_starting" => ServiceUnavailable::Starting,
                "service_start_failed" => ServiceUnavailable::StartFailed,
                "service_stopped_too_often" => ServiceUnavailable::StoppedTooOften,
                _ => ServiceUnavailable::NotRunning,
            };
            self.1.set_unavailable(failure);
        }
        *self.0.lock().expect("service health") = Snapshot {
            state,
            code,
            summary,
        };
    }
    pub fn snapshot(&self) -> Snapshot {
        self.0.lock().expect("service health").clone()
    }
}

enum Command {
    Restart,
    Stop,
}

pub struct ServiceSupervisor {
    send: mpsc::Sender<Command>,
    health: ServiceHealth,
    worker: Option<JoinHandle<()>>,
}

impl ServiceSupervisor {
    pub fn start(dir: PathBuf, relay: Arc<RelayState>) -> Result<Self, String> {
        let install = env::current_exe()
            .and_then(|path| path.canonicalize())
            .ok()
            .and_then(|path| path.parent().map(Path::to_owned))
            .ok_or("Missing installation root")?;
        let http = service_link::client()?;
        let (send, rx) = mpsc::channel();
        let health = ServiceHealth(
            Arc::new(std::sync::Mutex::new(Snapshot {
                state: "starting",
                code: Some("service_starting"),
                summary: None,
            })),
            relay.clone(),
        );
        relay.set_unavailable(ai_win_relay::ServiceUnavailable::Starting);
        let state = health.clone();
        let worker = thread::Builder::new()
            .name("atd-service".into())
            .spawn(move || {
                if cfg!(debug_assertions) {
                    connect_dev(&dir, &http, &relay, &rx, &state);
                } else {
                    supervise(&install, &dir, &http, &relay, &rx, &state);
                }
                relay.set_endpoint(None);
            })
            .map_err(|e| e.to_string())?;
        Ok(Self {
            send,
            health,
            worker: Some(worker),
        })
    }
    pub fn health(&self) -> ServiceHealth {
        self.health.clone()
    }
    pub fn restart(&self) {
        let _ = self.send.send(Command::Restart);
    }
}
impl Drop for ServiceSupervisor {
    fn drop(&mut self) {
        let _ = self.send.send(Command::Stop);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

fn connect_dev(
    dir: &Path,
    http: &Client,
    relay: &RelayState,
    rx: &mpsc::Receiver<Command>,
    health: &ServiceHealth,
) {
    loop {
        let endpoint = service_link::verified(dir, http, None, None)
            .ok()
            .map(|(_, ep)| ep);
        if endpoint.is_some() {
            health.write("running", None, None);
        } else {
            health.write(
                "unavailable",
                Some("service_not_running"),
                Some("Start the development service with pnpm dev.".into()),
            );
        }
        relay.set_endpoint(endpoint);
        if matches!(
            rx.recv_timeout(Duration::from_secs(1)),
            Ok(Command::Stop) | Err(mpsc::RecvTimeoutError::Disconnected)
        ) {
            break;
        }
    }
}

struct Running {
    process: Process,
    broker: Broker,
    endpoint: Option<Endpoint>,
}

fn start(install: &Path, dir: &Path, http: &Client) -> Result<Running, String> {
    if let Ok((process, endpoint)) = service_link::verified(dir, http, Some(install), None)
        && !shutdown(&process, &endpoint, http)
    {
        return Err("The previous bundled service did not shut down gracefully.".into());
    }
    // Never take over, kill, or launch against a live foreign installation.
    if service_link::recorded_owner_alive(dir) {
        return Err("Another service owns this data directory".into());
    }
    let pipe =
        broker::fresh_pipe().map_err(|error| format!("Generating broker endpoint: {error}"))?;
    let suspended = process::launch_suspended(install, dir, &pipe)
        .map_err(|error| format!("Preparing bundled service: {error}"))?;
    let mut broker = Broker::launch(install, &suspended.process, &pipe)
        .map_err(|error| format!("Starting sandbox broker: {error}"))?;
    if let Err(error) = broker.wait_ready(&pipe, Duration::from_secs(5)) {
        // Closing the service Job first lets the broker observe its service's exit.
        drop(suspended);
        return Err(format!("Waiting for sandbox broker: {error}"));
    }
    let process = suspended
        .resume()
        .map_err(|error| format!("Resuming bundled service: {error}"))?;
    Ok(Running {
        process,
        broker,
        endpoint: None,
    })
}

fn shutdown(process: &Process, endpoint: &Endpoint, http: &Client) -> bool {
    if !process.alive() {
        return true;
    }
    if !endpoint.owner_is_current() {
        return false;
    }
    let url = format!(
        "{}/v1/admin/shutdown",
        endpoint.base_url().trim_end_matches('/')
    );
    let _ = http.post(url).bearer_auth(endpoint.token()).send();
    let until = Instant::now() + Duration::from_secs(20);
    while process.alive() && Instant::now() < until {
        thread::sleep(Duration::from_millis(100));
    }
    !process.alive()
}

fn stop(running: Running, http: &Client) {
    if let Some(ep) = &running.endpoint
        && shutdown(&running.process, ep, http)
    {
        return;
    }
    if running.process.alive() {
        let _ = running.process.terminate();
    }
}

fn supervise(
    install: &Path,
    dir: &Path,
    http: &Client,
    relay: &RelayState,
    rx: &mpsc::Receiver<Command>,
    health: &ServiceHealth,
) {
    let mut policy = SupervisorPolicy::default();
    let mut initial = true;
    loop {
        let mut requested = None;
        let mut online = false;
        let mut failure = "The bundled agent service exited.".to_owned();
        health.write(
            if initial { "starting" } else { "restarting" },
            Some("service_starting"),
            None,
        );
        match start(install, dir, http) {
            Ok(mut running) => {
                let mut until = Instant::now() + Duration::from_secs(30);
                while running.process.alive() && running.broker.alive() {
                    if running
                        .endpoint
                        .as_ref()
                        .is_some_and(|ep| !ep.owner_is_current())
                    {
                        running.endpoint = None;
                        relay.set_endpoint(None);
                        until = Instant::now() + Duration::from_secs(30);
                        online = false;
                        health.write("restarting", Some("service_starting"), None);
                    }
                    if running.endpoint.is_none() {
                        running.endpoint = service_link::verified(
                            dir,
                            http,
                            Some(install),
                            Some(&running.process),
                        )
                        .ok()
                        .map(|(_, ep)| ep);
                    }
                    if running.endpoint.is_some() {
                        if !online {
                            policy.connected(Instant::now());
                            initial = false;
                            online = true;
                            health.write("running", None, None);
                        }
                        relay.set_endpoint(running.endpoint.clone());
                    } else if Instant::now() >= until {
                        failure = "The bundled service did not publish a verified endpoint.".into();
                        break;
                    }
                    match rx.recv_timeout(Duration::from_millis(250)) {
                        Ok(cmd) => {
                            requested = Some(cmd);
                            break;
                        }
                        Err(mpsc::RecvTimeoutError::Disconnected) => {
                            requested = Some(Command::Stop);
                            break;
                        }
                        Err(mpsc::RecvTimeoutError::Timeout) => {}
                    }
                }
                if !running.broker.alive() && running.process.alive() {
                    failure =
                        "The sandbox broker exited while the bundled service was running.".into();
                }
                relay.set_endpoint(None);
                stop(running, http);
            }
            Err(e) => failure = e,
        }
        if requested.is_none() {
            let delay = if initial {
                None
            } else {
                policy.exited(Instant::now())
            };
            if delay.is_none() {
                health.write(
                    "unavailable",
                    Some(if initial {
                        "service_start_failed"
                    } else {
                        "service_stopped_too_often"
                    }),
                    Some(failure),
                );
            } else {
                health.write("restarting", Some("service_starting"), Some(failure));
            }
            requested = match delay {
                Some(d) => match rx.recv_timeout(d) {
                    Ok(cmd) => Some(cmd),
                    Err(mpsc::RecvTimeoutError::Disconnected) => Some(Command::Stop),
                    Err(mpsc::RecvTimeoutError::Timeout) => None,
                },
                None => Some(rx.recv().unwrap_or(Command::Stop)),
            };
        }
        match requested {
            Some(Command::Stop) => break,
            Some(Command::Restart) => {
                policy.reset();
                initial = true;
            }
            None => {}
        }
    }
}
