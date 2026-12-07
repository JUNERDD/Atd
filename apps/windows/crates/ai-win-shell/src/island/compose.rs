use super::{Action, Island, card::Presentation};
use crate::app::module_windows::overlays::{Content, Input};
use ai_win_core::capabilities::{arbiter::DeviceResource, surfaces::DocumentToken};
use serde_json::{Value, json};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
    mpsc::{Receiver, TryRecvError},
};

const MAX_FILES: usize = 10;

#[derive(Default)]
pub(super) struct Draft {
    files: Vec<Value>,
    pending: Option<Pending>,
    failed: bool,
    pub removing: bool,
}

type Reply = Receiver<Result<(Vec<Value>, bool), String>>;
struct Pending {
    live: Arc<AtomicBool>,
    reply: Option<Reply>,
}

impl Drop for Pending {
    fn drop(&mut self) {
        self.live.store(false, Ordering::Release);
    }
}

impl Draft {
    pub fn busy(&self) -> bool {
        self.pending.is_some()
    }

    fn room(&self) -> bool {
        self.files.len() < MAX_FILES
    }

    pub fn remove(&mut self, index: usize) {
        if !self.busy() && index < self.files.len() {
            self.files.remove(index);
            self.failed = false;
            self.removing = !self.files.is_empty();
        }
    }

    fn append(&mut self, files: Vec<Value>) {
        for file in files {
            if !self.room() {
                break;
            }
            if !self.files.iter().any(|present| present["id"] == file["id"]) {
                self.files.push(file);
            }
        }
    }

    pub fn submission(&self, text: &str, open: bool) -> Option<Value> {
        if self.busy()
            || text.encode_utf16().count() > 4096
            || (!open && text.trim().is_empty() && self.files.is_empty())
        {
            return None;
        }
        Some(json!({"text":text,"files":self.files}))
    }

    pub fn render(&self, ui: &mut Presentation, attach_available: bool) {
        if self.removing {
            let group = ui.text("windows.island.compose.attachments");
            let remove = ui.text("windows.common.remove");
            for (index, file) in self.files.iter().enumerate() {
                let name = file["name"].as_str().unwrap_or_default();
                ui.row(group, name, remove, Action::RemoveFile(index));
            }
            ui.height = (114 + 42 * self.files.len() as i32).clamp(166, 490);
            ui.button(
                ui.text("commandOptions.key.back"),
                Action::ListFiles(false),
                true,
                true,
            );
            ui.content = Content::Activity(std::mem::take(&mut ui.groups));
            return;
        }
        ui.height = 210;
        // Use the same presentation identity during attachment state changes so the draft
        // remains in its owning WebView until the card is replaced.
        ui.input = Some(Input {
            submit_index: ui.actions.len(),
            placeholder: ui.text("windows.island.compose.placeholder").into(),
        });
        ui.button(
            ui.text("commandOptions.run"),
            Action::Compose(false),
            true,
            false,
        );
        let open = ui.actions.len();
        ui.button(
            ui.text("commandProgress.openInAtd"),
            Action::Compose(true),
            false,
            false,
        );
        ui.content = Content::Compose {
            draft_actions: vec![open],
        };
        if attach_available && !self.busy() && self.room() {
            ui.button(
                ui.text("windows.island.compose.attachFiles"),
                Action::Attach,
                false,
                false,
            );
        }
        if self.busy() {
            ui.card.body = ui.text("windows.island.compose.attaching").into();
        } else if self.failed {
            ui.card.body = ui.text("windows.island.compose.attachFailed").into();
        }
        if !self.files.is_empty() {
            let names = self
                .files
                .iter()
                .filter_map(|file| file["name"].as_str())
                .collect::<Vec<_>>();
            if !ui.card.body.is_empty() {
                ui.card.body.push_str("\n\n");
            }
            ui.card.body.push_str(&names.join("\n"));
            if !self.busy() {
                ui.button(
                    ui.text("windows.island.compose.manageAttachments"),
                    Action::ListFiles(true),
                    false,
                    false,
                );
            }
        }
    }
}

impl Island {
    pub(super) fn attach(&self, token: DocumentToken) {
        let live = Arc::new(AtomicBool::new(true));
        let remaining = {
            let mut current = self.current.borrow_mut();
            let Some(card) = current.as_mut().filter(|c| {
                c.token == token
                    && c.state["phase"] == "compose"
                    && c.state["attach"] == true
                    && !c.compose.busy()
                    && c.compose.room()
            }) else {
                return;
            };
            if !self.windows.compose_files_available(token) || !card.overlay.ready() {
                return;
            }
            card.compose.pending = Some(Pending {
                live: live.clone(),
                reply: None,
            });
            card.compose.failed = false;
            if self.draw(card).is_err() {
                card.compose.pending.take();
                return;
            }
            MAX_FILES - card.compose.files.len()
        };
        // The native dialog runs a nested STA loop. No borrow of Current survives that loop.
        let response = self
            .devices
            .claim(&[DeviceResource::Dialog])
            .map_err(str::to_owned)
            .and_then(|_lease| {
                self.windows
                    .pick_compose_files(token, live.clone(), remaining)
            });
        let mut current = self.current.borrow_mut();
        let Some(card) = current.as_mut() else { return };
        let Some(op) = card
            .compose
            .pending
            .as_mut()
            .filter(|p| Arc::ptr_eq(&p.live, &live))
        else {
            return;
        };
        match response {
            Ok(reply) => op.reply = Some(reply),
            Err(_) => {
                card.compose.pending.take();
                card.compose.failed = true;
                let _ = self.draw(card);
            }
        }
    }

    pub(super) fn poll_attachment(&self) {
        let mut current = self.current.borrow_mut();
        let Some(card) = current.as_mut() else { return };
        let Some(reply) = card.compose.pending.as_ref().and_then(|p| p.reply.as_ref()) else {
            return;
        };
        let result = match reply.try_recv() {
            Err(TryRecvError::Empty) => return,
            Ok(Ok(files)) => Ok(files),
            _ => Err(()),
        };
        card.compose.pending.take();
        if self.windows.document(super::Panel) != Some(card.token)
            || !self.windows.compose_files_available(card.token)
        {
            return;
        }
        match result {
            Ok((files, skipped)) => {
                card.compose.append(files);
                card.compose.failed = skipped;
            }
            Err(()) => card.compose.failed = true,
        }
        let _ = self.draw(card);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_only_submissions_remain_valid_and_empty_runs_do_not_dispatch() {
        let mut draft = Draft::default();
        assert!(draft.submission("", false).is_none());
        assert_eq!(
            draft.submission("", true).unwrap(),
            json!({"text":"","files":[]})
        );
        let chosen = json!({"id":"a","name":"file.txt","size":7,"type":"text/plain"});
        draft.append(vec![chosen.clone(), chosen.clone()]);
        assert_eq!(
            draft.submission("", false).unwrap()["files"],
            json!([chosen])
        );
        draft.remove(0);
        assert!(draft.submission("", false).is_none());
    }

    #[test]
    fn replacing_the_card_cancels_attachment_work_before_dispatch() {
        let live = Arc::new(AtomicBool::new(true));
        let draft = Draft {
            pending: Some(Pending {
                live: live.clone(),
                reply: None,
            }),
            ..Draft::default()
        };
        assert!(draft.submission("preserve my draft", true).is_none());
        drop(draft);
        assert!(!live.load(Ordering::Acquire));
    }
}
