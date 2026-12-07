use super::{Consent, approved};
use crate::capabilities::{
    shell_modules::ServiceOperation,
    surfaces::selection::{
        Failure, SERVICE_TEXT_LIMIT, State, native_consent,
        target::{Target, desktop_ready, foreground},
        worker::{Action, Answer, Gate, Pending, TIMEOUT},
    },
};
use ai_win_core::{
    capabilities::{
        arbiter::DeviceResource,
        surfaces::{DocumentToken, RendererSurface::Panel, SurfaceChange},
    },
    localization::Locale,
};
use serde_json::{Value, json};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, TryRecvError},
    },
    time::{Duration, Instant},
};
use windows::Win32::Foundation::HWND;

enum Step {
    Probe {
        pending: Pending,
        requester: String,
        since: Instant,
    },
    Prompt {
        answer: Receiver<bool>,
        reservation: u64,
        budget: Duration,
    },
    Read(Pending),
}
pub(in crate::capabilities::surfaces::selection) struct Read {
    owner: HWND,
    document: DocumentToken,
    visible: bool,
    target: Target,
    live: Arc<AtomicBool>,
    gate: Gate,
    step: Step,
    reply: Option<ServiceOperation>,
    watch: Option<Gate>,
}

impl Read {
    fn start(
        state: &State,
        owner: HWND,
        consumer: &Value,
        reply: &ServiceOperation,
    ) -> Result<Self, Failure> {
        let consent = Consent::for_caller(consumer).ok_or(Failure::Declined)?;
        let panel = state
            .windows
            .owner(Panel)
            .map_err(|_| Failure::Unavailable)?;
        let visible = matches!(consent, Consent::Task);
        let document = state.windows.document(Panel).ok_or(Failure::Unavailable)?;
        if owner != panel.hwnd || visible && !panel.visible || !reply.is_active() {
            return Err(Failure::Declined);
        }
        let lease = state
            .devices
            .claim(&[DeviceResource::ForegroundInput])
            .map_err(|_| Failure::Busy)?;
        let live = state
            .windows
            .bind_panel_read(document, visible)
            .ok_or(Failure::Interrupted)?;
        let flag = live.clone();
        let invocation = reply.invocation().clone();
        // A cached UIA element observes revocation, but owns no device. Only active work
        // (including a blocked provider or a native prompt) retains the foreground lease.
        let permission: Gate = Arc::new(move || {
            flag.load(Ordering::Acquire) && invocation.is_active() && desktop_ready()
        });
        let authority = permission.clone();
        let gate: Gate = Arc::new(move || {
            let _held = &lease;
            authority()
        });
        let target = Target::capture(foreground())?;
        let mut watch = None;
        let step = match consent {
            Consent::Task => {
                watch = input_watch();
                let read = state.worker.submit(
                    target,
                    Action::Read {
                        reservation: None,
                        limit: SERVICE_TEXT_LIMIT,
                    },
                    gate.clone(),
                )?;
                Step::Read(read)
            }
            Consent::Prompt(requester) => Step::Probe {
                requester: requester.into(),
                since: Instant::now(),
                pending: state
                    .worker
                    .submit(target, Action::Probe { permission }, gate.clone())?,
            },
        };
        Ok(Self {
            owner,
            document,
            visible,
            target,
            live,
            gate,
            step,
            reply: None,
            watch,
        })
    }

    fn current(&self, state: &State) -> bool {
        (self.gate)()
            && state.windows.document(Panel) == Some(self.document)
            && state
                .windows
                .owner(Panel)
                .is_ok_and(|p| p.hwnd == self.owner && (!self.visible || p.visible))
    }

    fn advance(&mut self, state: &State) -> Result<Option<String>, Failure> {
        if !self.current(state) {
            return Err(Failure::Interrupted);
        }
        match &self.step {
            Step::Probe {
                pending,
                requester,
                since,
            } => {
                let Some(answer) = pending.poll() else {
                    return Ok(None);
                };
                let Answer::Reserved(reservation) = answer? else {
                    return Err(Failure::Unavailable);
                };
                let budget = TIMEOUT.saturating_sub(since.elapsed());
                self.target.current()?;
                let app = self
                    .target
                    .identity
                    .app_name()
                    .ok_or(Failure::Unavailable)?;
                let dialog = state
                    .devices
                    .claim(&[DeviceResource::Dialog])
                    .map_err(|_| Failure::Busy)?;
                let gate = self.gate.clone();
                let (sender, answer) = mpsc::sync_channel(1);
                let owner = self.owner.0 as usize;
                let target = self.target;
                let (title, message) = if state.windows.locale() == Locale::SimplifiedChinese {
                    (
                        "读取选中的文本？",
                        format!("{requester} 请求读取 {app} 中选中的文本。"),
                    )
                } else {
                    (
                        "Read the selected text?",
                        format!("{requester} wants to read the text selected in {app}."),
                    )
                };
                // A system dialog pumps its own thread. The shell STA keeps draining revocations;
                // its navigation/visibility callback clears the same gate as the native timer.
                std::thread::Builder::new()
                    .name("selection-consent".into())
                    .spawn(move || {
                        let approved = approved(
                            || gate(),
                            || {
                                target.current().is_ok()
                                    && native_consent::confirm(
                                        HWND(owner as *mut _),
                                        title,
                                        &message,
                                        gate.clone(),
                                    )
                            },
                        );
                        drop((dialog, gate));
                        let _ = sender.send(approved);
                    })
                    .map_err(|_| Failure::Unavailable)?;
                self.step = Step::Prompt {
                    answer,
                    reservation,
                    budget,
                };
            }
            Step::Prompt {
                answer,
                reservation,
                budget,
            } => match answer.try_recv() {
                Err(TryRecvError::Empty) => {}
                Ok(true) => {
                    self.target = self.target.identity.restore(self.owner)?;
                    self.watch = input_watch();
                    self.step = Step::Read(state.worker.submit_until(
                        self.target,
                        Action::Read {
                            reservation: Some(*reservation),
                            limit: SERVICE_TEXT_LIMIT,
                        },
                        self.gate.clone(),
                        *budget,
                    )?);
                }
                _ => return Err(Failure::Declined),
            },
            Step::Read(pending) => {
                let Some(answer) = pending.poll() else {
                    return Ok(None);
                };
                let Answer::Text(text) = answer? else {
                    return Err(Failure::Unavailable);
                };
                self.target.verify(self.watch.is_none())?;
                if !self.current(state) || self.watch.as_ref().is_some_and(|watch| !watch()) {
                    return Err(Failure::Interrupted);
                }
                return Ok(Some(text));
            }
        }
        Ok(None)
    }
    fn finish(mut self, outcome: Result<String, Failure>) {
        self.live.store(false, Ordering::Release);
        if let Some(reply) = self.reply.take() {
            reply.complete(
                outcome
                    .map(|text| json!({"text":text}))
                    .map_err(Failure::message),
            );
        }
    }
}

impl Drop for Read {
    fn drop(&mut self) {
        self.live.store(false, Ordering::Release);
    }
}
fn input_watch() -> Option<Gate> {
    crate::capabilities::surfaces::hotkeys::input_watch().map(|watch| Arc::new(watch) as Gate)
}
impl State {
    pub(in crate::capabilities::surfaces::selection) fn begin_service_read(
        &self,
        owner: HWND,
        consumer: &Value,
        reply: ServiceOperation,
    ) {
        if self.service.borrow().is_some() {
            reply.complete(Err(Failure::Busy.message()));
            return;
        }
        match Read::start(self, owner, consumer, &reply) {
            Ok(mut read) => {
                read.reply = Some(reply);
                self.service.replace(Some(read));
            }
            Err(error) => reply.complete(Err(error.message())),
        }
    }
    pub(in crate::capabilities::surfaces::selection) fn poll_service_read(&self) {
        let Some(mut read) = self.service.take() else {
            return;
        };
        match read.advance(self) {
            Ok(None) => {
                self.service.replace(Some(read));
            }
            Ok(Some(text)) => read.finish(Ok(text)),
            Err(error) => read.finish(Err(error)),
        }
    }

    pub(in crate::capabilities::surfaces::selection) fn service_changed(
        &self,
        change: &SurfaceChange,
    ) {
        let cancel = self
            .service
            .borrow()
            .as_ref()
            .is_some_and(|read| match change {
                SurfaceChange::Closed => true,
                SurfaceChange::Invalidated(token) => *token == read.document,
                SurfaceChange::Visibility(false) => read.visible,
                _ => false,
            });
        if cancel {
            self.cancel_service_read();
        }
    }
    pub(in crate::capabilities::surfaces::selection) fn cancel_service_read(&self) {
        if let Some(read) = self.service.take() {
            read.finish(Err(Failure::Interrupted));
        }
    }
}
