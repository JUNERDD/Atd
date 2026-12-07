mod card;
mod export;
mod question;
use question::{Mode, Questions};
use serde_json::Value;

use crate::{
    app::module_windows::{
        ModuleWindows,
        capture_delivery::first_paint,
        overlays::{
            Overlay, Position,
            media::{Media, Preview, ResultAttachment},
        },
    },
    capabilities::{
        shell_modules::{Context, Extension, ServiceConnectionChange},
        surfaces::recording::asr,
    },
};
use ai_win_core::capabilities::surfaces::{
    DocumentToken, RendererSurface::Panel, SurfaceChange, SurfaceEvent,
};
use ai_win_relay::{Endpoint, RelayState};
use card::{Action, actions, result_card};
use export::Export;
use std::{
    cell::RefCell,
    rc::{Rc, Weak},
    sync::Arc,
    time::{Duration, Instant},
};

thread_local! {
    static LIVE: RefCell<Weak<Controller>> = const { RefCell::new(Weak::new()) };
}

pub(in crate::capabilities::surfaces) fn register(
    ctx: &Context,
) -> Result<Option<Box<dyn Extension>>, String> {
    let controller = Rc::new(Controller {
        windows: ctx.windows.clone(),
        relay: ctx.relay.clone(),
        current: RefCell::default(),
    });
    LIVE.with(|slot| slot.replace(Rc::downgrade(&controller)));
    Ok(Some(Box::new(Lightbox(controller))))
}

/// Called after successful import of an internally encoded long screenshot or recording.
pub(in crate::capabilities::surfaces) fn offer(
    windows: &ModuleWindows,
    token: DocumentToken,
    endpoint: &Endpoint,
    media: Media,
    file: Value,
    attachment: ResultAttachment,
    keyframes: std::sync::Arc<Vec<tempfile::TempPath>>,
) -> Result<first_paint::Receipt<Overlay>, String> {
    if token.surface() != Panel || windows.document(Panel) != Some(token) {
        return Err("The preview's task panel has changed.".into());
    }
    let controller = LIVE
        .with(|slot| slot.borrow().upgrade())
        .ok_or("Result preview is unavailable.")?;
    controller.offer(token, endpoint, media, file, attachment, keyframes)
}

struct Lightbox(Rc<Controller>);

struct Controller {
    windows: ModuleWindows,
    relay: Arc<RelayState>,
    current: RefCell<Option<View>>,
}

struct View {
    owner: ModuleWindows,
    relay: Arc<RelayState>,
    token: DocumentToken,
    endpoint: Endpoint,
    media: Media,
    overlay: Rc<Overlay>,
    full: bool,
    zoom_percent: u16,
    painted: Instant,
    first: first_paint::Gate,
    transcription: Option<asr::Unavailable>,
    questions: Questions,
    export: Export,
    attachment: ResultAttachment,
}

impl Drop for View {
    fn drop(&mut self) {
        self.export = Export::default();
        if self.relay.endpoint().as_ref() == Some(&self.endpoint)
            && self.owner.document(Panel) == Some(self.token)
        {
            self.questions.close(&self.owner, self.token);
        }
    }
}

impl Controller {
    fn offer(
        &self,
        token: DocumentToken,
        endpoint: &Endpoint,
        media: Media,
        file: Value,
        attachment: ResultAttachment,
        keyframes: std::sync::Arc<Vec<tempfile::TempPath>>,
    ) -> Result<first_paint::Receipt<Overlay>, String> {
        if self.windows.document(Panel) != Some(token)
            || self.relay.endpoint().as_ref() != Some(endpoint)
            || !attachment.matches_origin(token, endpoint, &file)
        {
            return Err("The result preview is no longer current.".into());
        }
        self.dismiss();
        let questions = Questions::new(media.kind(), file, keyframes, attachment.origin_life())?;
        let overlay = self.windows.overlay(token, Position::Top)?;
        let (receipt, first) = first_paint::Receipt::new(&overlay, Instant::now());
        let mut view = View {
            owner: self.windows.clone(),
            relay: self.relay.clone(),
            token,
            endpoint: endpoint.clone(),
            media,
            overlay,
            first,
            full: false,
            zoom_percent: 100,
            painted: Instant::now(),
            transcription: None,
            questions,
            export: Export::default(),
            attachment,
        };
        self.draw(&mut view)?;
        self.current.replace(Some(view));
        Ok(receipt)
    }

    fn draw(&self, view: &mut View) -> Result<(), String> {
        view.painted = Instant::now();
        view.overlay.clear_action_cancellation();
        if view.questions.mode != Mode::Closed {
            return view.questions.draw(&view.overlay, self.windows.locale());
        }
        let card = result_card(
            view.media.kind(),
            view.full,
            view.transcription,
            view.export.status(),
            view.attachment.status(),
            self.windows.locale(),
        );
        let (width, height) = if view.full { (920, 600) } else { (460, 280) };
        view.overlay.present_media(
            card,
            width,
            height,
            Preview::new(
                view.media.clone(),
                self.relay.clone(),
                view.endpoint.clone(),
                view.attachment.origin_life(),
            ),
            view.zoom_percent,
        )?;
        let save = actions(view.media.kind(), view.full)
            .iter()
            .position(|action| *action == Action::Save);
        if let (Some(cancel), Some(save)) = (view.export.cancellation(), save) {
            view.overlay.cancel_on_action([0, save], cancel);
        }
        Ok(())
    }

    fn dismiss(&self) {
        self.current.take();
    }
    fn tick(&self) {
        let Some(mut view) = self.current.take() else {
            return;
        };
        if !view.attachment.current(&self.windows)
            || self.relay.endpoint().as_ref() != Some(&view.endpoint)
            || !ModuleWindows::capture_desktop_active()
        {
            return;
        }
        match view.first.state() {
            first_paint::State::Waiting => {
                self.current.replace(Some(view));
                return;
            }
            first_paint::State::Cancelled => return,
            first_paint::State::Presented => {}
        }
        if !view.overlay.ready() && view.painted.elapsed() >= Duration::from_secs(4) {
            return;
        }
        let export_changed = view.export.refresh();
        if view.questions.mode != Mode::Closed {
            let changed = view.questions.tick(
                &self.windows,
                view.token,
                &self.relay,
                &view.endpoint,
                &view.overlay,
            );
            if !changed || self.draw(&mut view).is_ok() {
                self.current.replace(Some(view));
            }
            return;
        }
        let action = view
            .overlay
            .take_action()
            .and_then(|index| actions(view.media.kind(), view.full).get(index).copied());
        match action {
            Some(Action::Close) => return,
            Some(Action::Save) if !export_changed => {
                view.export.activate(|choose_path| {
                    self.windows.export_capture(
                        view.token,
                        &view.endpoint,
                        &view.media,
                        &view.attachment,
                        choose_path,
                    )
                });
            }
            Some(Action::Ask) => view.questions.reopen(),
            Some(Action::Attach) => view.attachment.attach(&self.windows),
            Some(Action::Open) => {
                view.overlay.hide();
                let Ok(overlay) = self.windows.overlay(view.token, Position::Center) else {
                    return;
                };
                view.overlay = overlay;
                view.full = true;
            }
            Some(Action::Transcription) if view.transcription.is_none() => {
                view.transcription = Some(asr::local_transcription());
            }
            Some(Action::ZoomOut) => view.zoom_percent = (view.zoom_percent - 25).max(50),
            Some(Action::ResetZoom) => view.zoom_percent = 100,
            Some(Action::ZoomIn) => view.zoom_percent = (view.zoom_percent + 25).min(250),
            _ if export_changed => {}
            _ => {
                self.current.replace(Some(view));
                return;
            }
        }
        if self.draw(&mut view).is_ok() {
            self.current.replace(Some(view));
        }
    }
}

impl Extension for Lightbox {
    fn calls(&self) -> &[&'static str] {
        &["recording.answer"]
    }
    fn call(
        &self,
        caller: &crate::app::module_windows::Caller,
        name: &str,
        args: &Value,
    ) -> Result<Value, String> {
        let mut current = self.0.current.borrow_mut();
        let view = current
            .as_mut()
            .filter(|v| {
                Some(v.token) == caller.token
                    && v.attachment.current(&self.0.windows)
                    && ModuleWindows::capture_desktop_active()
                    && self.0.relay.endpoint().as_ref() == Some(&v.endpoint)
            })
            .ok_or("The capture question expired.")?;
        if name != "recording.answer" || !self.0.windows.admits(caller) {
            return Err("Invalid result document.".into());
        }
        if view.questions.answer(args)? && view.questions.mode != Mode::Closed {
            self.0.draw(view)?;
        }
        Ok(serde_json::json!({}))
    }

    fn surface_event(&self, event: &SurfaceEvent) {
        if event.surface != Panel {
            return;
        }
        match event.change {
            SurfaceChange::Closed => {
                self.0.dismiss();
            }
            SurfaceChange::Invalidated(token)
                if self
                    .0
                    .current
                    .borrow()
                    .as_ref()
                    .is_some_and(|view| view.token == token) =>
            {
                self.0.dismiss();
            }
            _ => {}
        }
    }

    fn service_connection(&self, change: ServiceConnectionChange) {
        if matches!(change, ServiceConnectionChange::Disconnected(_)) {
            self.0.dismiss();
        }
    }

    fn tick(&self) {
        self.0.tick();
    }

    fn shutdown(&self) {
        self.0.dismiss();
    }
}
