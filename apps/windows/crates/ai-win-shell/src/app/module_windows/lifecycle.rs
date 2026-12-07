use super::*;

impl ModuleWindows {
    pub(in crate::app) fn bind(&self, app: &Rc<App>) {
        self.shared.borrow_mut().app = Rc::downgrade(app);
    }

    pub(in crate::app) fn opened(&self, app: &App, window: &Window) {
        if window.surface == Surface::Panel {
            self.shared.borrow_mut().panel_read.invalidate();
        }
        if overlays::protect(window.hwnd.get()).is_err() {
            app.imports.invalidate_capture();
        }
        self.update(app, &window.surface, |tracker, surface| {
            tracker.open(surface, window.visible());
        });
    }

    pub(in crate::app) fn closed(&self, app: &App, surface: &Surface) {
        if *surface == Surface::Panel {
            self.shared.borrow_mut().panel_read.invalidate();
            app.imports.invalidate(app);
        }
        self.update(app, surface, SurfaceLifecycle::close);
    }

    pub(in crate::app) fn invalidated(&self, app: &App, window: &Window) {
        if app.owns_window(window) {
            if window.surface == Surface::Panel {
                self.shared.borrow_mut().panel_read.invalidate();
                app.imports.invalidate(app);
            }
            self.update(app, &window.surface, SurfaceLifecycle::invalidate);
        }
    }

    pub(in crate::app) fn visibility(&self, app: &App, surface: &Surface, visible: bool) {
        if *surface == Surface::Panel && !visible {
            self.shared.borrow_mut().panel_read.hidden();
        }
        self.update(app, surface, |tracker, surface| {
            tracker.visibility(surface, visible)
        });
    }

    pub(in crate::app) fn display_changed(&self, app: &App, surface: &Surface) {
        self.update(app, surface, SurfaceLifecycle::display_changed);
        self.refresh_overlay_environment(true);
    }

    pub(in crate::app) fn appearance_changed(&self, app: &App) {
        self.shared.borrow_mut().lifecycle.appearance_changed();
        self.refresh_overlay_environment(false);
        (app.wake)();
    }

    fn update(
        &self,
        app: &App,
        surface: &Surface,
        update: impl FnOnce(&mut SurfaceLifecycle, RendererSurface),
    ) {
        if let Some(surface) = fixed(surface) {
            update(&mut self.shared.borrow_mut().lifecycle, surface);
            (app.wake)();
        }
    }

    pub(in crate::app) fn ready(&self, app: &App, window: &Window) {
        let Some(surface) = fixed(&window.surface) else {
            if matches!(window.surface, Surface::View { .. })
                && let Some(session) = renderer_session(app, &window.surface)
            {
                for event in self.shared.borrow().states.replay_dynamic() {
                    session.state(event.clone());
                }
            }
            return;
        };
        self.shared.borrow_mut().lifecycle.ready(surface);
        if let Some(session) = renderer_session(app, &window.surface) {
            for event in self.shared.borrow().states.replay(surface) {
                session.state(event.clone());
            }
        }
        // Deferred already left the WebView callback. Providers must see this token before
        // subsequent renderer calls use it and before they could start cancellable work.
        self.dispatch(app);
    }

    pub(in crate::app) fn dispatch(&self, app: &App) {
        let events = self.shared.borrow_mut().lifecycle.drain();
        for event in events {
            let current = {
                let lifecycle = &self.shared.borrow().lifecycle;
                match event.change {
                    SurfaceChange::Invalidated(_) | SurfaceChange::Closed => true,
                    SurfaceChange::Ready(token) => lifecycle.is_current(token),
                    _ => lifecycle.instance(event.surface) == Some(event.instance),
                }
            };
            if current {
                app.host.surface_event(event);
            }
        }
    }
}
