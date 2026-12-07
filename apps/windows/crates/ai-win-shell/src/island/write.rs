use super::{DocumentToken, Island};
use crate::capabilities::surfaces::selection;
use ai_win_core::localization::Locale;
use serde_json::json;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
    mpsc::{Receiver, TryRecvError},
};

pub(super) struct Pending {
    live: Arc<AtomicBool>,
    result: Option<Receiver<Result<(), &'static str>>>,
}

impl Drop for Pending {
    fn drop(&mut self) {
        self.live.store(false, Ordering::Release);
    }
}

impl Island {
    pub(super) fn write_answer(
        &self,
        token: DocumentToken,
        target: String,
        replace: bool,
        answer: String,
    ) {
        let live = Arc::new(AtomicBool::new(true));
        {
            let mut held = self.current.borrow_mut();
            let Some(card) = held
                .as_mut()
                .filter(|c| c.token == token && c.target == target && c.write.is_none())
            else {
                return;
            };
            card.write = Some(Pending {
                live: live.clone(),
                result: None,
            });
        }
        // Consent can run a native modal loop. Closing/replacing the card revokes the gate
        // immediately, including while the confirmation is still displayed.
        let receiver = selection::write_from_overlay(token, &target, replace, answer, {
            let live = live.clone();
            move || live.load(Ordering::Acquire)
        });
        let mut held = self.current.borrow_mut();
        let Some(card) = held.as_mut() else { return };
        let Some(pending) = card.write.as_mut().filter(|p| Arc::ptr_eq(&p.live, &live)) else {
            return;
        };
        if let Some(receiver) = receiver {
            pending.result = Some(receiver);
        } else {
            card.write.take();
            card.state["note"] = json!(self.write_failure());
            let _ = self.draw(card);
        }
    }

    fn write_failure(&self) -> &'static str {
        match self.windows.locale() {
            Locale::SimplifiedChinese => "写入已停止。请检查原输入框，也可以复制回答。",
            _ => "Writing stopped. Check the original field, or copy the answer.",
        }
    }

    pub(super) fn invalidate(&self, token: DocumentToken) {
        if self
            .warm
            .borrow()
            .as_ref()
            .is_some_and(|(doc, _)| *doc == token)
        {
            self.warm.take();
        }
        if self
            .current
            .borrow()
            .as_ref()
            .is_some_and(|card| card.token == token)
        {
            self.current.take();
        }
    }

    pub(super) fn poll_write(&self) {
        let mut held = self.current.borrow_mut();
        let Some(card) = held.as_mut() else {
            return;
        };
        let Some(pending) = card.write.as_ref() else {
            return;
        };
        if self.windows.document(super::Panel) != Some(card.token) || !card.overlay.ready() {
            card.write.take();
            return;
        }
        let Some(rx) = pending.result.as_ref() else {
            return;
        };
        match rx.try_recv() {
            Ok(Ok(())) => {
                let token = card.token;
                let target = card.target.clone();
                held.take();
                drop(held);
                let _ = self.windows.send(
                    token,
                    "commandProgress.action",
                    json!({"target":target,"action":"close"}),
                );
            }
            Err(TryRecvError::Empty) => {}
            _ => {
                card.write.take();
                card.state["note"] = json!(self.write_failure());
                let _ = self.draw(card);
            }
        }
    }
}
