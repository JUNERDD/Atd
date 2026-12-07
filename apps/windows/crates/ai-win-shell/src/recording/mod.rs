mod activation_wait;
pub(super) mod asr;
mod clock;
mod countdown;
mod encoding;
mod frames;
mod media_foundation;
mod mf_writer;
mod overlays;
mod process_loopback;
mod session_actions;
mod session_view;
mod stop_shortcut;
mod wasapi_audio;
mod worker;

use self::{
    countdown::Countdown,
    overlays::View,
    session_actions::active_action,
    wasapi_audio::Options,
    worker::{Failure, State, Worker},
};
use super::hotkeys::keyboard_handoff::on_input_desktop;
use crate::{
    app::module_windows::{
        ModuleWindows,
        overlays::{Overlay, Position},
    },
    capabilities::shell_modules::{Context, RendererCall},
    win32::open_system_settings,
};
use ai_win_core::{
    capabilities::{
        arbiter::{DeviceArbiter, DeviceResource, Lease},
        surfaces::DocumentToken,
    },
    hotkeys::Accelerator,
};
use ai_win_relay::{Endpoint, RelayState};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    rc::Rc,
    sync::{Arc, OnceLock, mpsc::TryRecvError},
    time::{Duration, Instant},
};
use windows::Graphics::Capture::GraphicsCaptureItem;

pub(super) use stop_shortcut::request as request_shortcut_stop;

const OVERLAY_TIMEOUT: Duration = Duration::from_secs(5);

pub(super) fn supported() -> bool {
    static AVAILABLE: OnceLock<bool> = OnceLock::new();
    *AVAILABLE.get_or_init(|| {
        media_foundation::Runtime::load()
            .and_then(|runtime| runtime.supports_h264())
            .unwrap_or(false)
    })
}

pub(super) struct Recorder {
    devices: DeviceArbiter,
    relay: Arc<RelayState>,
    wake: Arc<dyn Fn() + Send + Sync>,
    session: RefCell<Option<Session>>,
}

impl Recorder {
    pub fn new(context: &Context) -> Self {
        Self {
            devices: context.devices.clone(),
            relay: context.relay.clone(),
            wake: context.wake.clone(),
            session: RefCell::new(None),
        }
    }

    /// The caller passes a source from a successful native picker completion and an exclusive
    /// screen-capture lease. Nothing samples pixels or audio while the setup card is open.
    pub fn begin(
        &self,
        windows: &ModuleWindows,
        token: DocumentToken,
        item: GraphicsCaptureItem,
        lease: Lease,
        reply: RendererCall,
    ) {
        if !reply.is_active() || windows.document(token.surface()) != Some(token) {
            reply.complete(Ok(outcome("cancelled")));
            return;
        }
        if !supported() || !on_input_desktop() {
            reply.complete(Ok(outcome("notPermitted")));
            return;
        }
        let setup = (|| -> Result<Session, String> {
            if self.session.borrow().is_some() {
                return Err("A screen recording is already in progress.".into());
            }
            let endpoint = self
                .relay
                .endpoint()
                .ok_or("The local service is unavailable.")?;
            windows.protect_capture_windows()?;
            let overlay = windows.overlay(token, Position::Top)?;
            let mut session = Session {
                windows: windows.clone(),
                token,
                overlay,
                endpoint,
                reply: None,
                shown: None,
                repaint: Instant::now(),
                phase: Phase::Choice(Source {
                    item,
                    screen: lease,
                    options: Options::default(),
                }),
            };
            session.present()?;
            Ok(session)
        })();
        match setup {
            Ok(mut session) => {
                session.reply = Some(reply);
                self.session.replace(Some(session));
            }
            Err(error) => reply.complete(Err(error)),
        }
    }

    pub fn tick(&self) {
        let Some(mut session) = self.session.borrow_mut().take() else {
            return;
        };
        if session.current(self) && session.step(self) && session.present().is_ok() {
            self.session.replace(Some(session));
        }
    }

    pub fn cancel(&self) {
        if let Some(session) = self.session.borrow_mut().take()
            && let Phase::Active(active) = &session.phase
        {
            active.worker.cancel_and_wait();
        }
    }
}

struct Source {
    item: GraphicsCaptureItem,
    screen: Lease,
    options: Options,
}

struct Active {
    worker: Worker,
    options: Options,
    desired_pause: bool,
    confirming_discard: bool,
    stop_key: Rc<stop_shortcut::StopShortcut>,
    badge: Option<(Accelerator, Instant)>,
}

enum Phase {
    Choice(Source),
    Countdown(Source, Countdown),
    Ready(Source),
    Active(Active),
    Failed(Failure),
}

struct Session {
    windows: ModuleWindows,
    token: DocumentToken,
    overlay: Rc<Overlay>,
    endpoint: Endpoint,
    reply: Option<RendererCall>,
    shown: Option<View>,
    repaint: Instant,
    phase: Phase,
}

impl Session {
    fn current(&self, owner: &Recorder) -> bool {
        self.overlay.available()
            && on_input_desktop()
            && self.windows.document(self.token.surface()) == Some(self.token)
            && owner.relay.endpoint().as_ref() == Some(&self.endpoint)
            && self.reply.as_ref().is_none_or(RendererCall::is_active)
    }

    fn step(&mut self, owner: &Recorder) -> bool {
        if !self.overlay.ready() {
            return self.repaint.elapsed() < OVERLAY_TIMEOUT;
        }
        let action = self.overlay.take_action();
        match &mut self.phase {
            Phase::Choice(source) => match action {
                Some(0) => source.options.microphone = !source.options.microphone,
                Some(1) => source.options.system = !source.options.system,
                Some(2) => return false,
                Some(3) => {
                    let Phase::Choice(source) = self.replace_phase() else {
                        return false;
                    };
                    self.phase = Phase::Countdown(source, Countdown::default());
                }
                _ => {}
            },
            Phase::Countdown(_, countdown) => {
                let now = Instant::now();
                countdown.begin(now);
                if action == Some(1) {
                    return false;
                }
                let expired = countdown.remaining(now) == 0;
                if (action == Some(0) || expired)
                    && let Phase::Countdown(source, _) = self.replace_phase()
                {
                    self.phase = if action == Some(0) {
                        Phase::Choice(source)
                    } else {
                        Phase::Ready(source)
                    };
                }
            }
            Phase::Ready(_) => {
                // The live control generation has painted. Discard/Stop win over delayed startup.
                if matches!(action, Some(1 | 2)) || !on_input_desktop() {
                    return false;
                }
                let Phase::Ready(source) = self.replace_phase() else {
                    return false;
                };
                if action == Some(0) {
                    self.phase = Phase::Choice(source);
                } else {
                    self.start(owner, source);
                }
            }
            Phase::Active(active) => {
                if !active_action(active, self.shown, action) {
                    return false;
                }
                if active.worker.did_start()
                    && let Some(reply) = self.reply.take()
                {
                    reply.complete(Ok(outcome("recording")));
                }
                if active.poll_shortcut() || active.confirming_discard {
                    return true;
                }
                match active.worker.outcome.try_recv() {
                    Ok(Ok(Some(file))) => {
                        if self
                            .windows
                            .import_recording(self.token, &self.endpoint, file)
                            .is_ok()
                        {
                            return false;
                        }
                        self.phase = Phase::Failed(Failure::Storage);
                    }
                    Ok(Ok(None)) => return false,
                    Ok(Err(error)) => self.phase = Phase::Failed(error),
                    Err(TryRecvError::Disconnected) => self.phase = Phase::Failed(Failure::Encoder),
                    Err(TryRecvError::Empty) => {}
                }
            }
            Phase::Failed(failure) => {
                if let Some(reply) = self.reply.take() {
                    let reason = match failure {
                        Failure::ScreenPermission
                        | Failure::MicrophonePermission
                        | Failure::SystemPermission => "notPermitted",
                        _ => "cancelled",
                    };
                    reply.complete(Ok(outcome(reason)));
                }
                if let Some(index) = action {
                    if *failure == Failure::MicrophonePermission
                        && index == 0
                        && let Ok(owner) = self.windows.owner(self.token.surface())
                    {
                        let _ = open_system_settings(owner.hwnd, "system-microphone");
                    }
                    return false;
                }
            }
        }
        true
    }

    fn start(&mut self, owner: &Recorder, source: Source) {
        let microphone = if source.options.microphone {
            match owner.devices.claim(&[DeviceResource::Microphone]) {
                Ok(lease) => Some(lease),
                Err(_) => {
                    self.phase = Phase::Failed(Failure::AudioUnavailable);
                    return;
                }
            }
        } else {
            None
        };
        self.phase = match Worker::start(
            source.item,
            source.options,
            source.screen,
            microphone,
            owner.wake.clone(),
        ) {
            Ok(worker) => Phase::Active(Active {
                worker,
                options: source.options,
                desired_pause: false,
                confirming_discard: false,
                stop_key: stop_shortcut::StopShortcut::open(self.token),
                badge: None,
            }),
            Err(_) => Phase::Failed(Failure::Encoder),
        };
    }

    fn replace_phase(&mut self) -> Phase {
        std::mem::replace(&mut self.phase, Phase::Failed(Failure::Encoder))
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        if let Phase::Active(active) = &self.phase {
            active.worker.cancel();
        }
        if let Some(reply) = self.reply.take() {
            reply.complete(Ok(outcome("cancelled")));
        }
        self.overlay.hide();
    }
}

fn outcome(reason: &'static str) -> Value {
    json!({"ok":false,"reason":reason})
}
