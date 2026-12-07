mod card;

use crate::{
    app::module_windows::{
        ModuleWindows,
        overlays::{
            Overlay, Position,
            media::{Media, Preview},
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
) -> Result<(), String> {
    if token.surface() != Panel || windows.document(Panel) != Some(token) {
        return Err("The preview's task panel has changed.".into());
    }
    let controller = LIVE
        .with(|slot| slot.borrow().upgrade())
        .ok_or("Result preview is unavailable.")?;
    controller.offer(token, endpoint, media)
}

struct Lightbox(Rc<Controller>);

struct Controller {
    windows: ModuleWindows,
    relay: Arc<RelayState>,
    current: RefCell<Option<View>>,
}

struct View {
    token: DocumentToken,
    endpoint: Endpoint,
    media: Media,
    overlay: Rc<Overlay>,
    full: bool,
    zoom_percent: u16,
    painted: Instant,
    transcription: Option<asr::Unavailable>,
}

impl Controller {
    fn offer(&self, token: DocumentToken, endpoint: &Endpoint, media: Media) -> Result<(), String> {
        if self.windows.document(Panel) != Some(token)
            || self.relay.endpoint().as_ref() != Some(endpoint)
        {
            return Err("The result preview is no longer current.".into());
        }
        self.current.take();
        let view = View {
            token,
            endpoint: endpoint.clone(),
            media,
            overlay: self.windows.overlay(token, Position::Top)?,
            full: false,
            zoom_percent: 100,
            painted: Instant::now(),
            transcription: None,
        };
        self.draw(&view)?;
        self.current.replace(Some(view));
        Ok(())
    }

    fn draw(&self, view: &View) -> Result<(), String> {
        let card = result_card(
            view.media.kind(),
            view.full,
            view.transcription,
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
            ),
            view.zoom_percent,
        )
    }

    fn tick(&self) {
        let Some(mut view) = self.current.take() else {
            return;
        };
        if self.windows.document(Panel) != Some(view.token)
            || self.relay.endpoint().as_ref() != Some(&view.endpoint)
        {
            return;
        }
        if !view.overlay.ready() && view.painted.elapsed() >= Duration::from_secs(4) {
            return;
        }
        let action = view
            .overlay
            .take_action()
            .and_then(|index| actions(view.media.kind(), view.full).get(index).copied());
        match action {
            Some(Action::Close) => return,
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
            _ => {
                self.current.replace(Some(view));
                return;
            }
        }
        view.painted = Instant::now();
        if self.draw(&view).is_ok() {
            self.current.replace(Some(view));
        }
    }
}

impl Extension for Lightbox {
    fn surface_event(&self, event: &SurfaceEvent) {
        if event.surface != Panel {
            return;
        }
        match event.change {
            SurfaceChange::Closed => {
                self.0.current.take();
            }
            SurfaceChange::Invalidated(token)
                if self
                    .0
                    .current
                    .borrow()
                    .as_ref()
                    .is_some_and(|view| view.token == token) =>
            {
                self.0.current.take();
            }
            _ => {}
        }
    }

    fn service_connection(&self, change: ServiceConnectionChange) {
        if matches!(change, ServiceConnectionChange::Disconnected(_)) {
            self.0.current.take();
        }
    }

    fn tick(&self) {
        self.0.tick();
    }

    fn shutdown(&self) {
        self.0.current.take();
    }
}
