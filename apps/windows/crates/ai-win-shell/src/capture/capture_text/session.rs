mod control;

use super::{
    Reading,
    presentation::{self, Action, Command, View},
    result::{State, Update},
};
use crate::app::module_windows::{ModuleWindows, overlays::Overlay};
use crate::capabilities::surfaces::capture::{
    Capture, Request,
    editor::{Editor, TextStatus},
    save,
    texture::Pixels,
};
use ai_win_core::capabilities::surfaces::DocumentToken;
use serde_json::{Value, json};
use std::{
    rc::Rc,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, TryRecvError},
    },
    time::{Duration, Instant},
};
use windows::Win32::Security::Cryptography::{BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom};

const OPEN_LIMIT: Duration = Duration::from_secs(5);
const RUN_LIMIT: Duration = Duration::from_secs(600);

pub(super) enum Outcome {
    Working,
    Closed,
    Opened,
}

enum Phase {
    Draft(Option<Pixels>),
    Importing {
        result: Receiver<Result<Value, String>>,
        choice: Choice,
    },
    Run(Run),
    Failed(String),
}

enum Choice {
    Question(String),
    Command(String),
}

impl Choice {
    fn apply(&self, wire: &mut Value) {
        match self {
            Self::Question(question) => wire["question"] = json!(question),
            Self::Command(id) => wire["commandId"] = json!(id),
        }
    }
}

struct Run {
    current: Update,
    expires: Instant,
    stopping: bool,
    adjusting: bool,
    awaits_update: bool,
}

pub(in crate::capabilities::surfaces::capture) struct Session {
    overlay: Rc<Overlay>,
    id: String,
    editor_id: u64,
    reading: Reading,
    live: Arc<AtomicBool>,
    created: Instant,
    actions: Vec<Action>,
    command_page: usize,
    dirty: bool,
    announced: bool,
    phase: Phase,
    update: Option<Update>,
}

impl Session {
    pub(super) fn new(
        overlay: Rc<Overlay>,
        editor_id: u64,
        pixels: Pixels,
        reading: Reading,
    ) -> Result<Self, String> {
        Ok(Self {
            overlay,
            id: run_id()?,
            editor_id,
            reading,
            live: Arc::new(AtomicBool::new(true)),
            created: Instant::now(),
            actions: Vec::new(),
            command_page: 0,
            dirty: true,
            announced: false,
            phase: Phase::Draft(Some(pixels)),
            update: None,
        })
    }

    pub(super) fn editor_id(&self) -> u64 {
        self.editor_id
    }

    pub(super) fn update(&mut self, args: &Value) {
        let Phase::Run(run) = &self.phase else { return };
        if args["runId"] != self.id {
            return;
        }
        if let Some(update) = Update::parse(args, self.reading.bounds)
            && (run.current.state == State::Working
                || run.awaits_update
                || update.state != State::Working)
        {
            self.update = Some(update);
        }
    }

    pub(super) fn close(&mut self, windows: &ModuleWindows, token: DocumentToken) {
        if self.announced {
            let _ = self.event(windows, token, "close", None);
            self.announced = false;
        }
        self.overlay.hide();
        self.live.store(false, Ordering::Release);
    }

    pub(super) fn tick(
        &mut self,
        capture: &Capture,
        request: &Request,
        editor: &Editor,
        commands: &[Command],
    ) -> Outcome {
        if !matches!(self.phase, Phase::Failed(_)) && !editor.text_current(self.editor_id) {
            return Outcome::Closed;
        }
        if !self.overlay.available()
            || (!self.overlay.initialized() && self.created.elapsed() > OPEN_LIMIT)
        {
            let _ = editor.text_status(self.editor_id, TextStatus::Failed);
            return Outcome::Closed;
        }
        if let Some((index, text)) = self.overlay.take_submission()
            && let Some(action) = self.actions.get(index).cloned()
            && (self.update.is_none()
                || matches!(action, Action::Cancel | Action::Stop | Action::Open))
        {
            match self.act(action, text, capture, request, editor, commands) {
                Ok(Outcome::Working) => {}
                Ok(other) => return other,
                Err(error) => self.fail(capture, request, editor, error),
            }
        }
        if let Some(update) = self.update.take()
            && let Phase::Run(run) = &mut self.phase
        {
            if update.state != State::Working {
                run.stopping = false;
                if update.state == State::Done {
                    let _ = editor.text_status(self.editor_id, TextStatus::Done);
                }
            }
            run.awaits_update = false;
            run.current = update;
            self.dirty = !run.adjusting;
        }
        if let Phase::Importing { result, choice } = &self.phase {
            match result.try_recv() {
                Ok(Ok(file)) => {
                    let mut wire = self.reading.wire(file, &self.id, request.long);
                    choice.apply(&mut wire);
                    if let Err(error) = capture.windows.send(request.token, "captureText.run", wire)
                    {
                        self.fail(capture, request, editor, error);
                    } else {
                        self.announced = true;
                        self.phase = Phase::Run(Run {
                            current: Update::initial(),
                            expires: Instant::now() + RUN_LIMIT,
                            stopping: false,
                            adjusting: false,
                            awaits_update: false,
                        });
                        self.dirty = true;
                    }
                }
                Ok(Err(error)) => self.fail(capture, request, editor, error),
                Err(TryRecvError::Disconnected) => self.fail(
                    capture,
                    request,
                    editor,
                    "Screenshot staging stopped.".into(),
                ),
                Err(TryRecvError::Empty) => {}
            }
        }
        if matches!(&self.phase, Phase::Run(run)
            if Instant::now() >= run.expires && (run.awaits_update || run.current.state == State::Working))
        {
            self.fail(
                capture,
                request,
                editor,
                "The screenshot task timed out.".into(),
            );
        }
        if self.dirty {
            let view = match &self.phase {
                Phase::Draft(_) => View::Compose {
                    reading: &self.reading,
                    commands,
                    page: self.command_page.min(commands.len().saturating_sub(1) / 8),
                },
                Phase::Importing { .. } => View::Importing,
                Phase::Run(run) if run.adjusting => View::Adjust(&run.current),
                Phase::Run(run) => View::Answer {
                    update: &run.current,
                    stopping: run.stopping,
                },
                Phase::Failed(error) => View::Failure(error),
            };
            match presentation::render(&self.overlay, &self.id, capture.windows.locale(), view) {
                Ok(actions) => {
                    self.actions = actions;
                    self.dirty = false;
                }
                Err(_) => return Outcome::Closed,
            }
        }
        Outcome::Working
    }

    fn event(
        &self,
        windows: &ModuleWindows,
        token: DocumentToken,
        action: &str,
        extra: Option<(&str, Value)>,
    ) -> Result<(), String> {
        let mut payload = json!({"runId":self.id,"action":action});
        if let Some((key, value)) = extra {
            payload[key] = value;
        }
        windows.send(token, "captureText.action", payload)
    }

    fn fail(&mut self, capture: &Capture, request: &Request, editor: &Editor, error: String) {
        if self.announced {
            let _ = self.event(&capture.windows, request.token, "close", None);
            self.announced = false;
        }
        let _ = editor.text_status(self.editor_id, TextStatus::Failed);
        self.live.store(false, Ordering::Release);
        self.reading.text.clear();
        self.reading.bounds = None;
        self.update = None;
        self.phase = Phase::Failed(error);
        self.dirty = true;
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.live.store(false, Ordering::Release);
        self.overlay.hide();
    }
}

fn run_id() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    // SAFETY: A system RNG fills the initialized, fixed-size buffer with a fresh run identity.
    unsafe { BCryptGenRandom(None, &mut bytes, BCRYPT_USE_SYSTEM_PREFERRED_RNG).ok() }
        .map_err(|_| "Could not create screenshot task identity.".to_owned())?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}
