#[cfg_attr(not(windows), allow(dead_code))]
mod activation_wait;
#[cfg(windows)]
pub(super) mod asr;
#[cfg(windows)]
mod audio_driver;
#[cfg_attr(not(windows), allow(dead_code))]
mod clock;
#[cfg_attr(not(windows), allow(dead_code))]
mod commands;
#[cfg(windows)]
mod controls;
#[cfg_attr(not(windows), allow(dead_code))]
mod countdown;
#[cfg_attr(not(windows), allow(dead_code))]
mod encoding;
#[cfg_attr(not(windows), allow(dead_code))]
mod endpoint_permit;
#[cfg(windows)]
mod frames;
#[cfg(windows)]
mod keyframes;
#[cfg(windows)]
mod media_foundation;
#[cfg(windows)]
mod mf_writer;
#[cfg(windows)]
mod native_hud;
#[cfg(windows)]
mod overlays;
#[cfg_attr(not(windows), allow(dead_code))]
mod pcm;
#[cfg(windows)]
mod process_loopback;
#[cfg(windows)]
mod qpc;
#[cfg(windows)]
mod session_actions;
#[cfg(windows)]
mod session_view;
#[cfg(windows)]
mod stop_shortcut;
#[cfg(all(test, not(windows)))]
mod timeline_tests;
#[cfg(windows)]
mod wasapi_audio;
#[cfg(windows)]
mod worker;
#[cfg(windows)]
mod worker_errors;

#[cfg(all(test, not(windows)))]
use timeline_tests::{audio_driver, frames, keyframes, mf_writer, wasapi_audio, worker};

#[cfg(windows)]
use {
    self::{
        countdown::Countdown,
        overlays::View,
        session_actions::{active_action, outcome},
        wasapi_audio::Options,
        worker::{Failure, State, Worker},
    },
    super::hotkeys::keyboard_handoff::on_input_desktop,
    crate::{
        app::module_windows::{
            ModuleWindows,
            capture_delivery::CaptureReservation,
            overlays::{Overlay, Position},
        },
        capabilities::shell_modules::{Context, RendererCall},
        win32::open_system_settings,
    },
    ai_win_core::{
        capabilities::{
            arbiter::{DeviceArbiter, DeviceResource, Lease},
            surfaces::DocumentToken,
        },
        hotkeys::Accelerator,
    },
    ai_win_relay::{Endpoint, RelayState},
    std::{
        cell::RefCell,
        rc::Rc,
        sync::{Arc, mpsc::TryRecvError},
        time::{Duration, Instant},
    },
    windows::Graphics::Capture::GraphicsCaptureItem,
};

#[cfg(windows)]
pub(crate) use session_actions::supported;
#[cfg(windows)]
pub(super) use stop_shortcut::request as request_shortcut_stop;

#[cfg(windows)]
const OVERLAY_TIMEOUT: Duration = Duration::from_secs(5);

#[cfg(windows)]
pub(super) struct Recorder {
    devices: DeviceArbiter,
    relay: Arc<RelayState>,
    wake: Arc<dyn Fn() + Send + Sync>,
    session: RefCell<Option<Session>>,
}

#[cfg(windows)]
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
        capture_life: Rc<CaptureReservation>,
    ) {
        if !reply.is_active()
            || !capture_life.active()
            || windows.document(token.surface()) != Some(token)
        {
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
                hud: None,
                endpoint,
                capture_life,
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

#[cfg(windows)]
struct Source {
    item: GraphicsCaptureItem,
    screen: Lease,
    options: Options,
}

#[cfg(windows)]
struct Active {
    worker: Worker,
    options: Options,
    intent: controls::Intent,
    stop_key: Rc<stop_shortcut::StopShortcut>,
    badge: Option<(Accelerator, Instant)>,
}

#[cfg(windows)]
enum Phase {
    Choice(Source),
    Countdown(Source, Countdown),
    Ready(Source),
    Active(Active),
    Failed(Failure),
}

#[cfg(windows)]
struct Session {
    windows: ModuleWindows,
    token: DocumentToken,
    overlay: Rc<Overlay>,
    hud: Option<native_hud::Hud>,
    endpoint: Endpoint,
    capture_life: Rc<CaptureReservation>,
    reply: Option<RendererCall>,
    shown: Option<View>,
    repaint: Instant,
    phase: Phase,
}

#[cfg(windows)]
impl Session {
    fn step(&mut self, owner: &Recorder) -> bool {
        if !self.presentation_ready() {
            return self.repaint.elapsed() < OVERLAY_TIMEOUT;
        }
        let action = self.presentation_action();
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
                if active.poll_shortcut() || active.intent.confirming() {
                    return true;
                }
                match active.worker.outcome.try_recv() {
                    Ok(Ok(Some(recorded))) => {
                        if !self.current(owner) {
                            return false;
                        }
                        if self
                            .windows
                            .import_recording(
                                self.token,
                                &self.endpoint,
                                recorded.video,
                                recorded.keyframes,
                            )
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
}
