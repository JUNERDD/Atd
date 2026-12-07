use super::{
    Failure, State, clipboard_paste, native_consent,
    target::{Target, desktop_ready, foreground},
    worker::{self, Action, Answer, Gate, Pending, Worker},
    write_reply::{Completion, Reply, active, complete},
    write_target::{Mode, Offer},
};
use crate::{
    app::module_windows::Caller,
    capabilities::{shell_modules::RendererCall, surfaces::hotkeys},
};
use ai_win_core::{
    capabilities::{
        arbiter::{DeviceResource, Lease},
        surfaces::{DocumentToken, RendererSurface::Panel},
    },
    localization::Locale,
};
use serde_json::{Value, json};
use std::{
    sync::{Arc, atomic::Ordering},
    thread,
};

const MAX_WRITE_UNITS: usize = 1_000_000;

pub(super) struct WriteRequest<'a> {
    pub panel: DocumentToken,
    pub owner: windows::Win32::Foundation::HWND,
    pub mode: Mode,
    pub text: &'a str,
    pub typing: bool,
    pub exact_offer: Option<&'a str>,
}

pub(super) struct PendingWrite {
    panel: DocumentToken,
    lease: Lease,
    pending: Pending,
    gate: Gate,
    worker: Worker,
    token: String,
    collapse: bool,
    reply: Reply,
    target: Target,
    text: String,
    typing: bool,
}

impl State {
    pub(super) fn show_offer(&self) {
        let offer = self.offer.borrow();
        let active = desktop_ready() && hotkeys::input_watch().is_some();
        let visible = self.windows.owner(Panel).is_ok_and(|window| window.visible);
        let payload = match offer.as_ref().filter(|(panel, offer)| {
            active
                && visible
                && self.windows.document(Panel) == Some(*panel)
                && offer.active()
                && (offer.identity.is_foreground()
                    || self
                        .windows
                        .owner(Panel)
                        .is_ok_and(|owner| owner.hwnd.0 as usize == foreground()))
        }) {
            Some((_, offer)) => json!({"offer":{"app":offer.app,"replaces":offer.replaces}}),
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
        let offer = self
            .current_offer(panel, exact_offer)
            .ok_or(Failure::TargetChanged)?;
        let lease = self
            .devices
            .claim(&[DeviceResource::ForegroundInput, DeviceResource::Clipboard])
            .map_err(|_| Failure::Busy)?;
        let dialog = self
            .devices
            .claim(&[DeviceResource::Dialog])
            .map_err(|_| Failure::Busy)?;
        let consent_reply = reply.clone();
        let (title, body) = prompt(self.windows.locale(), &offer);
        if !native_consent::confirm(
            owner,
            title,
            &body,
            Arc::new(move || active(&consent_reply)),
        ) {
            return Err(Failure::Declined);
        }
        drop(dialog);
        if !active(&reply) || !current() {
            return Err(Failure::Interrupted);
        }
        let target = offer.identity.restore(owner)?;
        let watch = hotkeys::input_watch().ok_or(Failure::Unavailable)?;
        let lifecycle = self.write_lifecycle.clone();
        let waiting = lifecycle.clone();
        let guarded_reply = reply.clone();
        let gate: Gate =
            Arc::new(move || waiting.load(Ordering::Acquire) && active(&guarded_reply) && watch());
        let pending = self.worker.submit(
            target,
            Action::PrepareWrite {
                token: offer.id.clone(),
                mode,
                focused: exact_offer.is_none(),
            },
            gate.clone(),
        )?;
        self.offer.borrow_mut().take();
        self.show_offer();
        self.writing.replace(Some(PendingWrite {
            panel,
            lease,
            pending,
            gate,
            worker: self.worker.clone(),
            token: offer.id,
            collapse: mode == Mode::After,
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
            Ok(Answer::WriteReady) if (write.gate)() && write.target.current().is_ok() => {
                write.start()
            }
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

impl PendingWrite {
    fn start(self) {
        let fallback = self.reply.clone();
        let task = thread::Builder::new()
            .name("windows-text-paste".into())
            .spawn(move || {
                let _lease = self.lease;
                if !(self.gate)() {
                    complete(&self.reply, Err(Failure::Interrupted));
                    return;
                }
                let revalidate = |first, budget: std::time::Duration| {
                    let target = Target::capture(foreground())?;
                    if target.identity != self.target.identity {
                        return Err(Failure::TargetChanged);
                    }
                    let pending = self.worker.submit_until(
                        target,
                        Action::RevalidateWrite {
                            token: self.token.clone(),
                            first,
                            collapse: first && self.collapse,
                        },
                        self.gate.clone(),
                        budget.min(worker::TIMEOUT),
                    )?;
                    match pending.wait()? {
                        Answer::WriteReady => Ok(()),
                        _ => Err(Failure::Protected),
                    }
                };
                let result = clipboard_paste::write(
                    self.text,
                    self.typing,
                    self.target.identity,
                    self.gate.clone(),
                    revalidate,
                );
                complete(&self.reply, result);
            });
        if task.is_err() {
            complete(&fallback, Err(Failure::Unavailable));
        }
    }
}

fn prompt(locale: Locale, offer: &Offer) -> (&'static str, String) {
    if locale == Locale::SimplifiedChinese {
        (
            "写入文本？",
            format!("允许 Atd 写入 {} 中先前选定的文本位置？", offer.app),
        )
    } else {
        (
            "Write text?",
            format!(
                "Allow Atd to write into the selected field in {}?",
                offer.app
            ),
        )
    }
}
