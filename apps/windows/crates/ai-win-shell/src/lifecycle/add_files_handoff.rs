mod mailbox;

use super::explorer_sparse::normalize_selection;
use crate::{app::app_loop::App, capabilities::client::Service, win32::Surface};
use ai_win_core::{
    capabilities::surfaces::RendererSurface,
    explorer_protocol::{Burst, Command, Ticket},
};
use mailbox::{consume, publish};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    collections::{HashSet, VecDeque},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, SyncSender, TrySendError},
    },
    time::Instant,
};

#[derive(Debug)]
pub enum Entry {
    Normal,
    Silent,
    InstallPending {
        restart: bool,
        check: bool,
    },
    Files(Ticket),
    Toast,
    #[cfg(feature = "win11-widgets-board")]
    Board,
}

impl Entry {
    pub fn parse() -> Result<Self, String> {
        let args: Vec<_> = std::env::args_os().skip(1).collect();
        Ok(match args.as_slice() {
            [] => Self::Normal,
            [flag] if flag == "--pending-update-session" => Self::InstallPending {
                restart: true,
                check: false,
            },
            [flag, option] if flag == "--pending-update-session" && option == "--no-restart" => {
                Self::InstallPending {
                    restart: false,
                    check: false,
                }
            }
            [flag, check]
                if flag == "--pending-update-session"
                    && check == "--check-mirror"
                    && option_env!("ATD_WINDOWS_REHEARSAL_MIRROR_ID").is_some() =>
            {
                Self::InstallPending {
                    restart: true,
                    check: true,
                }
            }
            [flag, check, no_restart]
                if flag == "--pending-update-session"
                    && check == "--check-mirror"
                    && no_restart == "--no-restart"
                    && option_env!("ATD_WINDOWS_REHEARSAL_MIRROR_ID").is_some() =>
            {
                Self::InstallPending {
                    restart: false,
                    check: true,
                }
            }
            [argument] if argument == "--launched-at-login" => Self::Silent,
            [argument] if embedding(argument) => Self::Toast,
            [one, two] if embedding(one) && embedding(two) => Self::Toast,
            #[cfg(feature = "win11-widgets-board")]
            [flag] if flag == "--widget-board" => Self::Board,
            #[cfg(feature = "win11-widgets-board")]
            [one, two]
                if (one == "--widget-board" && embedding(two))
                    || (embedding(one) && two == "--widget-board") =>
            {
                Self::Board
            }
            [flag, path] if flag == "--add-file" => {
                Self::Files(publish(&[
                    normalize_selection(Path::new(path)).ok_or("Invalid Explorer selection.")?
                ])?)
            }
            [flag, ticket] if flag == "--add-files" => Self::Files(Ticket::try_from(
                ticket
                    .to_str()
                    .ok_or("Invalid Explorer ticket.")?
                    .to_owned(),
            )?),
            _ => return Err("Invalid Atd startup arguments.".into()),
        })
    }

    pub fn background(&self) -> bool {
        match self {
            Self::Silent | Self::Toast | Self::InstallPending { .. } => true,
            #[cfg(feature = "win11-widgets-board")]
            Self::Board => true,
            _ => false,
        }
    }

    pub fn forwarded(&self) -> Option<Command> {
        match self {
            Self::Normal => Some(Command::ShowPanel),
            Self::Files(ticket) => Some(Command::AddFiles {
                ticket: ticket.clone(),
            }),
            Self::Silent | Self::Toast | Self::InstallPending { .. } => None,
            #[cfg(feature = "win11-widgets-board")]
            Self::Board => Some(Command::WidgetBoard),
        }
    }
}

fn embedding(argument: &std::ffi::OsStr) -> bool {
    argument.to_str().is_some_and(|text| {
        text.eq_ignore_ascii_case("-Embedding") || text.eq_ignore_ascii_case("/Embedding")
    })
}

pub struct Imports {
    burst: RefCell<Burst<Ticket>>,
    ready: RefCell<VecDeque<Vec<Ticket>>>,
    results: Receiver<Value>,
    queue: SyncSender<Vec<Ticket>>,
    pending: RefCell<Option<Value>>,
    quit: Arc<AtomicBool>,
}

impl Imports {
    pub fn new(service: Service, wake: Arc<dyn Fn() + Send + Sync>) -> Result<Self, String> {
        let (queue, incoming) = mpsc::sync_channel::<Vec<Ticket>>(2);
        let (outgoing, results) = mpsc::sync_channel(16);
        let quit = Arc::new(AtomicBool::new(false));
        let stop = quit.clone();
        std::thread::Builder::new()
            .name("explorer-import".into())
            .spawn(move || {
                while let Ok(tickets) = incoming.recv() {
                    if stop.load(Ordering::Acquire) {
                        break;
                    }
                    let paths: Vec<_> = tickets
                        .iter()
                        .flat_map(|ticket| {
                            consume(ticket).unwrap_or_else(|_| {
                                let _ = report(
                                    &outgoing,
                                    &wake,
                                    failure(Path::new("Explorer selection")),
                                );
                                Vec::new()
                            })
                        })
                        .collect();
                    import(&service, paths, &stop, |event| {
                        report(&outgoing, &wake, event)
                    });
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(Self {
            burst: RefCell::new(Burst::default()),
            ready: RefCell::default(),
            results,
            queue,
            pending: RefCell::default(),
            quit,
        })
    }

    pub fn has_room(&self) -> bool {
        self.ready.borrow().len() < 4 && self.burst.borrow().has_room()
    }

    pub fn accept(&self, ticket: Ticket) {
        self.burst.borrow_mut().push(Instant::now(), ticket);
    }

    pub fn tick(&self, app: &App) {
        if let Some(batch) = self.burst.borrow_mut().take_ready(Instant::now()) {
            self.ready.borrow_mut().push_back(batch);
        }
        let offered = app
            .relay
            .endpoint()
            .is_some()
            .then(|| self.ready.borrow_mut().pop_front())
            .flatten();
        if let Some(batch) = offered {
            let rejected = match self.queue.try_send(batch) {
                Ok(()) => None,
                Err(TrySendError::Full(batch)) => Some(batch),
                Err(TrySendError::Disconnected(_)) => return,
            };
            if let Some(batch) = rejected {
                self.ready.borrow_mut().push_front(batch);
            }
        }
        let Some(token) = app.module_windows.document(RendererSurface::Panel) else {
            return;
        };
        let mut pending = self.pending.borrow_mut();
        for _ in 0..16 {
            let Some(event) = pending.take().or_else(|| self.results.try_recv().ok()) else {
                break;
            };
            if app
                .module_windows
                .send(token, "resources.imported", event.clone())
                .is_err()
            {
                *pending = Some(event);
                break;
            }
        }
    }

    pub fn show(app: &App) {
        if app.windows.get(&Surface::Panel).is_some() {
            app.show_panel(true);
        }
    }
}

impl Drop for Imports {
    fn drop(&mut self) {
        self.quit.store(true, Ordering::Release);
    }
}

fn report(queue: &SyncSender<Value>, wake: &Arc<dyn Fn() + Send + Sync>, event: Value) -> bool {
    let sent = queue.send(event).is_ok();
    if sent {
        wake();
    }
    sent
}

fn failure(path: &Path) -> Value {
    json!({"resources":[],"folders":[],"failures":[problem(path)]})
}

fn problem(path: &Path) -> Value {
    json!({"name":path.file_name().unwrap_or_default().to_string_lossy(),"reason":"failed"})
}

fn import(service: &Service, paths: Vec<PathBuf>, stop: &AtomicBool, send: impl Fn(Value) -> bool) {
    let mut seen = HashSet::new();
    let mut folders = Vec::new();
    let mut files = Vec::new();
    let mut failures = Vec::new();
    for path in paths {
        if stop.load(Ordering::Acquire) {
            return;
        }
        if !seen.insert(path.clone()) {
            continue;
        }
        match std::fs::metadata(&path) {
            Ok(meta) if meta.is_file() => files.push(path),
            Ok(meta) if meta.is_dir() => folders.push(path),
            _ => failures.push(problem(&path)),
        }
    }
    let endpoint = service.endpoint();
    for (key, group) in [("resources", files), ("folders", folders)] {
        for batch in group.chunks(10) {
            if stop.load(Ordering::Acquire) {
                return;
            }
            let result = endpoint.as_ref().map_err(Clone::clone).and_then(|ep| {
                if key == "resources" {
                    service.imported_at(Some(ep), batch, false)
                } else {
                    service.folders_at(Some(ep), batch)
                }
            });
            match result {
                Ok(result) => {
                    let mut event =
                        json!({"resources":[],"folders":[],"failures":result["failures"]});
                    event[key] = result[key].clone();
                    if !send(event) {
                        return;
                    }
                }
                Err(_) => failures.extend(batch.iter().map(|path| problem(path))),
            }
        }
    }
    for batch in failures.chunks(10) {
        if !send(json!({"resources":[],"folders":[],"failures":batch})) {
            return;
        }
    }
}
