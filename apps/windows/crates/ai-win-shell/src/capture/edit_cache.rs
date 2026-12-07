use super::editor::HistorySnapshot;
use ai_win_core::capabilities::surfaces::DocumentToken;
use ai_win_relay::Endpoint;
use std::collections::VecDeque;

const MAX_ITEMS: usize = 6;
const MAX_PIXELS: usize = 16_000_000;

#[derive(Default)]
pub(super) struct EditCache {
    scope: Option<(DocumentToken, Endpoint)>,
    items: VecDeque<Entry>,
    pixels: usize,
}

struct Entry {
    id: String,
    history: HistorySnapshot,
    pixels: usize,
}

impl EditCache {
    pub(super) fn retain_scope(
        &mut self,
        document: Option<DocumentToken>,
        endpoint: Option<&Endpoint>,
    ) {
        if self.scope.as_ref().zip(document.zip(endpoint)).is_some_and(
            |((previous, service), (current, endpoint))| {
                *previous == current && service == endpoint
            },
        ) {
            return;
        }
        self.items.clear();
        self.pixels = 0;
        self.scope = document.zip(endpoint.cloned());
    }

    pub(super) fn lookup(
        &mut self,
        document: DocumentToken,
        endpoint: &Endpoint,
        id: &str,
    ) -> Option<HistorySnapshot> {
        self.retain_scope(Some(document), Some(endpoint));
        let index = self.items.iter().position(|entry| entry.id == id)?;
        let entry = self.items.remove(index)?;
        let history = entry.history.clone();
        self.items.push_back(entry);
        Some(history)
    }

    pub(super) fn remember(
        &mut self,
        document: DocumentToken,
        endpoint: &Endpoint,
        id: &str,
        history: HistorySnapshot,
    ) {
        self.retain_scope(Some(document), Some(endpoint));
        self.remove(id);
        let pixels = history.retained_pixels();
        if !(1..=MAX_PIXELS).contains(&pixels) {
            return;
        }
        while self.items.len() >= MAX_ITEMS || self.pixels + pixels > MAX_PIXELS {
            let Some(entry) = self.items.pop_front() else {
                return;
            };
            self.pixels -= entry.pixels;
        }
        self.pixels += pixels;
        self.items.push_back(Entry {
            id: id.to_owned(),
            history,
            pixels,
        });
    }

    pub(super) fn remove(&mut self, id: &str) {
        if let Some(index) = self.items.iter().position(|entry| entry.id == id)
            && let Some(entry) = self.items.remove(index)
        {
            self.pixels -= entry.pixels;
        }
    }
}

impl super::Capture {
    pub(super) fn finish_save(
        &self,
        mut request: super::Request,
        file: serde_json::Value,
        saved_at: String,
    ) {
        if !self.active(&request) {
            request.reply.complete(Ok(super::cancelled()));
            return;
        }
        if let Some(id) = file["id"].as_str()
            && let Some(history) = request.history.take()
        {
            self.edit_cache
                .borrow_mut()
                .remember(request.token, &request.endpoint, id, history);
        }
        let mut reply = serde_json::json!({
            "ok": true, "capturedAt": saved_at, "context": null, "file": file,
        });
        if let Some(command) = request.launch.take() {
            reply["launch"] = serde_json::json!({
                "kind":"command", "id":command.id, "arguments":command.arguments, "intent":command.intent
            });
        }
        request.reply.complete(Ok(reply));
    }
}
