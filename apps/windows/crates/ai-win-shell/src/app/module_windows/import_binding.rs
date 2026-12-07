use crate::app::{app_loop::App, module_windows::overlays::media::Media};
use ai_win_core::capabilities::surfaces::{DocumentToken, RendererSurface::Panel};
use ai_win_relay::{Endpoint, RelayState};
use std::{
    cell::RefCell,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

#[derive(Default)]
pub(in crate::app) struct DocumentLife(RefCell<Option<(DocumentToken, Arc<AtomicBool>)>>);

impl DocumentLife {
    pub(in crate::app) fn invalidate(&self) {
        if let Some((_, flag)) = self.0.take() {
            flag.store(false, Ordering::Release);
        }
    }

    pub(in crate::app) fn bind(
        &self,
        app: &App,
        token: DocumentToken,
        endpoint: &Endpoint,
    ) -> Option<Binding> {
        if app.module_windows.document(Panel) != Some(token)
            || app.relay.endpoint().as_ref() != Some(endpoint)
        {
            return None;
        }
        let live = self.for_token(token);
        Some(Binding {
            token,
            endpoint: endpoint.clone(),
            relay: app.relay.clone(),
            live,
            preview: None,
        })
    }

    fn for_token(&self, token: DocumentToken) -> Arc<AtomicBool> {
        let live = self
            .0
            .borrow()
            .as_ref()
            .filter(|(doc, _)| *doc == token)
            .map(|(_, flag)| flag.clone());
        live.unwrap_or_else(|| {
            self.invalidate();
            let flag = Arc::new(AtomicBool::new(true));
            self.0.replace(Some((token, flag.clone())));
            flag
        })
    }
}

impl Drop for DocumentLife {
    fn drop(&mut self) {
        self.invalidate();
    }
}

pub(in crate::app) struct Binding {
    pub token: DocumentToken,
    pub endpoint: Endpoint,
    pub relay: Arc<RelayState>,
    pub(in crate::app) live: Arc<AtomicBool>,
    pub preview: Option<Media>,
}

impl Binding {
    pub(in crate::app) fn deliver(&self, app: &App, result: serde_json::Value) -> bool {
        if !self.current(app) {
            return false;
        }
        let Some(session) = super::renderer_session(app, &crate::win32::Surface::Panel) else {
            return false;
        };
        ai_win_core::bridge::coding::event("resources.imported", result)
            .is_ok_and(|event| session.document_event(event))
    }
    pub(in crate::app) fn active(&self) -> bool {
        self.live.load(Ordering::Acquire) && self.relay.endpoint().as_ref() == Some(&self.endpoint)
    }
    pub(in crate::app) fn current(&self, app: &App) -> bool {
        self.active() && app.module_windows.document(Panel) == Some(self.token)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ai_win_core::capabilities::surfaces::SurfaceLifecycle;

    #[test]
    fn pending_import_expires_when_original_document_reloads() {
        let life = DocumentLife::default();
        let mut documents = SurfaceLifecycle::default();
        documents.open(Panel, true);
        let first = documents.ready(Panel).unwrap();
        let flag = life.for_token(first);
        assert!(Arc::ptr_eq(&flag, &life.for_token(first)));
        let (release, wait) = std::sync::mpsc::channel();
        let slow = std::thread::spawn(move || {
            wait.recv().unwrap();
            flag.load(Ordering::Acquire)
        });
        documents.invalidate(Panel);
        let next = life.for_token(documents.ready(Panel).unwrap());
        release.send(()).unwrap();
        assert!(!slow.join().unwrap());
        assert!(next.load(Ordering::Acquire));
        drop(life);
        assert!(!next.load(Ordering::Acquire));
    }
}
