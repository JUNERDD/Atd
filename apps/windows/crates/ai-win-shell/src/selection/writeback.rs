#[cfg_attr(not(windows), allow(dead_code))]
pub(super) mod apply;
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) mod consent_gate;
#[cfg(windows)]
mod dispatch;
#[cfg(windows)]
mod focus;
#[cfg_attr(not(windows), allow(dead_code))]
mod job_gate;

#[cfg(windows)]
use {
    super::{
        Failure, State, native_consent,
        target::{Target, desktop_ready, foreground},
        worker::{Action, Answer, Gate, Pending, Worker},
        write_reply::{Completion, Reply, active, complete},
        write_target::{Mode, Offer, focused_edit},
    },
    crate::{app::module_windows::Caller, capabilities::shell_modules::RendererCall, hotkeys},
    ai_win_core::{
        capabilities::{
            arbiter::DeviceResource,
            surfaces::{DocumentToken, RendererSurface::Panel},
        },
        localization::Locale,
    },
    serde_json::{Value, json},
    std::sync::{Arc, atomic::Ordering},
};

#[cfg(windows)]
const MAX_WRITE_UNITS: usize = 1_000_000;

#[cfg(windows)]
pub(super) struct WriteRequest<'a> {
    pub panel: DocumentToken,
    pub owner: windows::Win32::Foundation::HWND,
    pub mode: Mode,
    pub text: &'a str,
    pub typing: bool,
    pub exact_offer: Option<&'a str>,
}

#[cfg(windows)]
pub(super) struct PendingWrite {
    panel: DocumentToken,
    pending: Pending,
    gate: Gate,
    worker: Worker,
    token: Option<String>,
    reply: Reply,
    target: Target,
    text: String,
    typing: bool,
}

#[cfg(windows)]
impl State {
    pub(super) fn show_offer(&self) {
        let visible = self.windows.owner(Panel).ok();
        let recent = visible
            .as_ref()
            .and_then(|owner| focus::current(owner.hwnd, false));
        let active = desktop_ready() && hotkeys::input_watch().is_some();
        let payload = match recent.filter(|_| active && visible.is_some_and(|owner| owner.visible))
        {
            Some(offer) => json!({"offer":{"app":offer.app,"replaces":offer.replaces()}}),
            None => json!({}),
        };
        let _ = self
            .windows
            .publish_state(Panel, "text.writeOffer", payload);
    }

    pub(super) fn start_write(
        &self,
        caller: &Caller,
        name: &str,
        args: &Value,
        reply: RendererCall,
    ) {
        let reply = Completion::Renderer(reply).register();
        let request = (|| {
            let panel = caller.token.ok_or(Failure::TargetChanged)?;
            if !self.windows.admits(caller) {
                return Err(Failure::TargetChanged);
            }
            let mode = args["mode"]
                .as_str()
                .and_then(Mode::parse)
                .ok_or(Failure::Unavailable)?;
            let text = args["text"].as_str().ok_or(Failure::TooLong)?;
            let exact_offer = if name == "text.writeFocused" {
                None
            } else {
                Some(args["target"].as_str().ok_or(Failure::TargetChanged)?)
            };
            Ok(WriteRequest {
                panel,
                owner: caller.owner,
                mode,
                text,
                typing: args["typing"] == true,
                exact_offer,
            })
        })();
        if let Err(failure) = request.and_then(|request| self.prepare_write(request, reply.clone()))
        {
            complete(&reply, Err(failure));
        }
    }

    pub(super) fn current_offer(
        &self,
        panel: DocumentToken,
        exact_offer: Option<&str>,
    ) -> Option<Offer> {
        let owner = self.windows.owner(Panel).ok()?.hwnd;
        if !desktop_ready()
            || self.windows.document(Panel) != Some(panel)
            || hotkeys::input_watch().is_none()
        {
            return None;
        }
        self.offer
            .borrow()
            .as_ref()
            .filter(|(token, offer)| {
                *token == panel
                    && offer.active()
                    && exact_offer.is_none_or(|id| id == offer.id)
                    && (foreground() == owner.0 as usize || offer.identity.is_foreground())
            })
            .map(|(_, offer)| offer.clone())
    }

    pub(super) fn prepare_write(
        &self,
        request: WriteRequest<'_>,
        reply: Reply,
    ) -> Result<(), Failure> {
        let WriteRequest {
            panel,
            owner,
            mode,
            text,
            typing,
            exact_offer,
        } = request;
        let current = || {
            self.windows.document(Panel) == Some(panel)
                && self
                    .windows
                    .owner(Panel)
                    .is_ok_and(|window| window.hwnd == owner)
        };
        if !current() || !active(&reply) || self.writing.borrow().is_some() {
            return Err(Failure::TargetChanged);
        }
        if text.is_empty()
            || text.contains('\0')
            || text.encode_utf16().take(MAX_WRITE_UNITS + 1).count() > MAX_WRITE_UNITS
        {
            return Err(Failure::TooLong);
        }
        let (identity, app, token, press) = if let Some(id) = exact_offer {
            let offer = self
                .current_offer(panel, Some(id))
                .ok_or(Failure::TargetChanged)?;
            (offer.identity, offer.app, Some(offer.id), None)
        } else {
            let press = focus::press(owner)?;
            if mode != Mode::Cursor && !press.target.replaces() {
                return Err(Failure::NoSelection);
            }
            (
                press.target.identity,
                press.target.app,
                None,
                Some(press.field),
            )
        };
        let lease = self
            .devices
            .claim(&[DeviceResource::ForegroundInput])
            .map_err(|_| Failure::Busy)?;
        let dialog = self
            .devices
            .claim(&[DeviceResource::Dialog])
            .map_err(|_| Failure::Busy)?;
        let consent_reply = reply.clone();
        let (title, body) = prompt(self.windows.locale(), &app, token.is_some());
        let consent_field = press.clone();
        let confirmed = native_consent::confirm(
            owner,
            title,
            &body,
            Arc::new(move || {
                active(&consent_reply)
                    && consent_field
                        .as_ref()
                        .is_none_or(|field| field.live().is_ok())
            }),
        );
        drop(dialog);
        consent_gate::finish(confirmed, active(&reply) && current(), press.as_deref())?;
        let target = identity.restore(owner)?;
        if let Some(field) = &press {
            field.verify(focused_edit(target)?)?;
        }
        let watch = hotkeys::input_watch().ok_or(Failure::Unavailable)?;
        let lifecycle = self.write_lifecycle.clone();
        let waiting = lifecycle.clone();
        let guarded_reply = reply.clone();
        let gate = job_gate::retain_lease(
            Arc::new(move || waiting.load(Ordering::Acquire) && active(&guarded_reply) && watch()),
            lease,
        );
        let prepare = if let Some(press) = press {
            Action::PrepareFocusedWrite { mode, press }
        } else {
            Action::PrepareWrite {
                token: token.clone().ok_or(Failure::TargetChanged)?,
                mode,
                focused: false,
            }
        };
        let pending = self.worker.submit(target, prepare, gate.clone())?;
        self.offer.borrow_mut().take();
        self.show_offer();
        self.writing.replace(Some(PendingWrite {
            panel,
            pending,
            gate,
            worker: self.worker.clone(),
            token,
            reply,
            target,
            text: text.to_owned(),
            typing,
        }));
        Ok(())
    }

    pub(super) fn finish_write(&self) {
        let state = self
            .writing
            .borrow()
            .as_ref()
            .and_then(|write| write.pending.poll());
        let Some(state) = state else {
            return;
        };
        let Some(write) = self.writing.borrow_mut().take() else {
            return;
        };
        match state {
            Ok(answer) if (write.gate)() && write.target.current().is_ok() => match answer {
                Answer::WriteReady => {
                    if let Some(token) = write.token.clone() {
                        write.start(token);
                    } else {
                        complete(&write.reply, Err(Failure::TargetChanged));
                    }
                }
                Answer::WriteTarget(token) if write.token.is_none() => write.start(token),
                _ => complete(&write.reply, Err(Failure::TargetChanged)),
            },
            Ok(_) => complete(&write.reply, Err(Failure::TargetChanged)),
            Err(failure) => complete(&write.reply, Err(failure)),
        }
    }

    pub(super) fn abandon_write(&self, panel: Option<DocumentToken>) {
        let relevant = self
            .writing
            .borrow()
            .as_ref()
            .is_some_and(|write| panel.is_none_or(|token| write.panel == token));
        if relevant && let Some(write) = self.writing.borrow_mut().take() {
            complete(&write.reply, Err(Failure::Interrupted));
        }
    }
}

#[cfg(windows)]
fn prompt(locale: Locale, app: &str, exact: bool) -> (&'static str, String) {
    let title = locale
        .text("windows.selection.write.title")
        .unwrap_or("Write text?");
    let body_key = if exact {
        "windows.selection.write.selectedBody"
    } else {
        "windows.selection.write.focusedBody"
    };
    let body = locale.text(body_key).unwrap_or_default().replace("%@", app);
    (title, body)
}
