//! Keep one user-confirmed capture until it is delivered, explicitly discarded, or expires.
#[cfg_attr(not(windows), allow(dead_code))]
mod file;
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) mod first_paint;
#[cfg_attr(not(windows), allow(dead_code))]
mod model;
#[cfg(windows)]
mod native;
#[cfg_attr(not(windows), allow(dead_code))]
mod receipt;
#[cfg_attr(not(windows), allow(dead_code))]
mod reservation;
#[cfg(windows)]
mod saving;
#[cfg(windows)]
mod view;

#[cfg(windows)]
pub(in crate::app) use reservation::CaptureSlot;
#[cfg(windows)]
pub(crate) use {
    native::{FolderOwner, WritableFolder, choose_folder},
    receipt::{DeliveryOutcome, Receipt},
    reservation::CaptureReservation,
};

#[cfg(windows)]
use {
    super::{
        ModuleWindows,
        import_binding::Binding,
        overlays::{
            Overlay,
            media::{Kind, Media, ResultAttachment},
        },
    },
    crate::app::app_loop::App,
    model::{Action, Issue},
    receipt::Outcome,
    serde_json::Value,
    std::{
        path::PathBuf,
        sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
            mpsc::{self, Receiver, SyncSender, TryRecvError},
        },
    },
    tempfile::TempPath,
    view::{Input, View},
};

#[cfg(windows)]
pub(in crate::app) use view::ImportCapture;

#[cfg(windows)]
pub(crate) enum Destination {
    Attachment,
    CopyFailed,
    Card,
    Recording(Vec<TempPath>),
    Save(Option<PathBuf>),
    SaveFromResult {
        folder: Option<PathBuf>,
        source: std::fs::File,
        origin: Arc<AtomicBool>,
    },
}

#[cfg(windows)]
enum Phase {
    Start,
    Importing(Receiver<Result<Value, Issue>>),
    Presenting(first_paint::Receipt<Overlay>, Value),
    Prompt(Issue),
    Choosing(Issue),
    Saving(saving::Copy),
}

#[cfg(windows)]
enum Next {
    Continue(Phase),
    Finish(Outcome),
}

#[cfg(windows)]
pub(in crate::app) struct Delivery {
    binding: Arc<Binding>,
    live: Arc<AtomicBool>,
    file: Arc<TempPath>,
    kind: Kind,
    destination: Destination,
    preview: Option<view::PreviewSource>,
    answer: SyncSender<Outcome>,
    phase: Phase,
    view: View,
}

#[cfg(windows)]
impl Delivery {
    pub(in crate::app) fn new(
        binding: Binding,
        file: TempPath,
        kind: Kind,
        destination: Destination,
    ) -> Result<(Self, Option<Receipt>), String> {
        let ext = if kind.image() { "png" } else { "mp4" };
        if file
            .extension()
            .is_none_or(|e| !e.eq_ignore_ascii_case(ext))
        {
            return Err("Unexpected capture file format.".into());
        }
        let detached = matches!(destination, Destination::Recording(_));
        let live = Arc::new(AtomicBool::new(true));
        let (answer, result) = mpsc::sync_channel(1);
        let receipt = (!detached).then(|| Receipt::new(live.clone(), result));
        Ok((
            Self {
                binding: Arc::new(binding),
                file: Arc::new(file),
                kind,
                destination,
                preview: None,
                answer,
                phase: Phase::Start,
                view: View::default(),
                live,
            },
            receipt,
        ))
    }

    fn current(&self, app: &App) -> bool {
        !app.quitting.get()
            && self.live.load(Ordering::Acquire)
            && self.binding.current(app)
            && ModuleWindows::capture_desktop_active()
    }

    fn authorized(&self, app: &App) -> bool {
        self.current(app) && self.binding.endpoint.owner_is_current()
    }

    fn explicit_result_save(&self) -> bool {
        matches!(self.destination, Destination::SaveFromResult { .. })
    }

    pub(in crate::app) fn tick(
        &mut self,
        app: &App,
        submit: impl FnOnce(ImportCapture) -> bool,
    ) -> bool {
        if !self.authorized(app) {
            return false;
        }
        let windows = app.module_windows.for_surfaces();
        let phase = std::mem::replace(&mut self.phase, Phase::Start);
        let next = match phase {
            Phase::Start => self.start(app, &windows, submit),
            Phase::Importing(reply) => self.advance_import(app, &windows, reply),
            Phase::Presenting(mut first, file) => match first.poll(std::time::Instant::now()) {
                None => Next::Continue(Phase::Presenting(first, file)),
                Some(true) => Next::Finish(Ok(DeliveryOutcome::Imported(file))),
                Some(false) => self.prompt(&windows, Issue::Preview),
            },
            Phase::Prompt(issue) => self.prompt_action(app, &windows, issue),
            Phase::Choosing(issue) => self.choose_path(app, &windows, issue),
            Phase::Saving(copy) => self.advance_save(app, &windows, copy),
        };
        match next {
            Next::Continue(phase) => {
                self.phase = phase;
                true
            }
            Next::Finish(outcome) => {
                if self.authorized(app) {
                    let _ = self.answer.send(outcome);
                }
                false
            }
        }
    }

    fn start(
        &mut self,
        app: &App,
        windows: &ModuleWindows,
        submit: impl FnOnce(ImportCapture) -> bool,
    ) -> Next {
        if self.preview.is_some() {
            return self.present_imported(app, windows);
        }
        match &self.destination {
            Destination::CopyFailed => self.prompt(windows, Issue::Copy),
            Destination::Save(folder) | Destination::SaveFromResult { folder, .. } => {
                match folder {
                    Some(folder) => self.prepare_save(
                        app,
                        windows,
                        folder.join(self.configured_name()),
                        Issue::Cancelled(false),
                    ),
                    None => Next::Continue(Phase::Choosing(Issue::Cancelled(false))),
                }
            }
            _ => {
                let (result, reply) = mpsc::sync_channel(1);
                let size = self.file.metadata().ok().map(|m| m.len());
                match model::submit(size, || {
                    submit(ImportCapture {
                        file: self.file.clone(),
                        binding: self.binding.clone(),
                        live: self.live.clone(),
                        result,
                    })
                }) {
                    Ok(()) => Next::Continue(Phase::Importing(reply)),
                    Err(issue) => self.prompt(windows, issue),
                }
            }
        }
    }

    fn advance_import(
        &mut self,
        app: &App,
        windows: &ModuleWindows,
        reply: Receiver<Result<Value, Issue>>,
    ) -> Next {
        let value = match reply.try_recv() {
            Ok(Ok(value)) => value,
            Err(TryRecvError::Empty) => return Next::Continue(Phase::Importing(reply)),
            Err(TryRecvError::Disconnected) => return self.prompt(windows, Issue::Import),
            Ok(Err(issue)) => return self.prompt(windows, issue),
        };
        let file = match model::imported(&value) {
            Ok(file) => file,
            Err(issue) => return self.prompt(windows, issue),
        };
        if !self.authorized(app) {
            return Next::expired();
        }
        if matches!(
            self.destination,
            Destination::Card | Destination::Recording(_)
        ) {
            let frames = match &mut self.destination {
                Destination::Recording(frames) => std::mem::take(frames),
                _ => Vec::new(),
            };
            self.preview = Some(view::PreviewSource::new(value, file, frames));
            return self.present_imported(app, windows);
        }
        Next::Finish(Ok(DeliveryOutcome::Imported(file)))
    }

    fn prompt(&mut self, windows: &ModuleWindows, issue: Issue) -> Next {
        self.view.show(windows, self.binding.token, issue);
        Next::Continue(Phase::Prompt(issue))
    }

    fn prompt_action(&mut self, app: &App, windows: &ModuleWindows, issue: Issue) -> Next {
        let action = match self.view.input(issue) {
            Input::Waiting => return Next::Continue(Phase::Prompt(issue)),
            Input::Action(action) => action,
            Input::Native => match self.native_choice(app, windows, issue, &|| false) {
                Ok(Some(action)) => action,
                Ok(None) => return Next::expired(),
                Err(error) => return Next::Finish(Err(error)),
            },
        };
        if !self.authorized(app) {
            return Next::expired();
        }
        match action {
            Action::Discard => Next::Finish(Ok(DeliveryOutcome::Discarded)),
            Action::Save => {
                self.view.clear();
                Next::Continue(Phase::Choosing(issue))
            }
            Action::Retry => {
                self.view.clear();
                Next::Continue(Phase::Start)
            }
            Action::Cancel => Next::Continue(Phase::Prompt(issue)),
        }
    }

    fn native_choice(
        &self,
        app: &App,
        windows: &ModuleWindows,
        issue: Issue,
        interrupted: &dyn Fn() -> bool,
    ) -> Result<Option<Action>, String> {
        if !self.authorized(app) {
            return Ok(None);
        }
        let owner = windows.owner(self.binding.token.surface())?;
        let copy = view::Copy::new(windows.locale(), issue);
        let stop = || !self.authorized(app) || interrupted();
        native::choose(owner.hwnd, copy.title, copy.body, &copy.buttons, &stop)
            .map_err(|_| "Windows could not show capture recovery.".into())
    }

    fn extension(&self) -> &'static str {
        if self.kind.image() { "png" } else { "mp4" }
    }

    fn default_name(&self) -> &'static str {
        if self.kind.image() {
            "Screenshot.png"
        } else {
            "Recording.mp4"
        }
    }
}

#[cfg(windows)]
impl Next {
    fn expired() -> Self {
        Self::Finish(Err("Capture delivery expired.".into()))
    }
}

#[cfg(windows)]
impl Drop for Delivery {
    fn drop(&mut self) {
        self.live.store(false, Ordering::Release);
        self.view.clear();
    }
}
