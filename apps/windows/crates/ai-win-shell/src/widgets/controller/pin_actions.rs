use super::{
    super::{
        pin_menu::{self, Choice},
        pins_model::Pin,
        windows::{Action, desktop_drop, frame_for},
    },
    *,
};
use windows::Win32::{Foundation::RECT, UI::HiDpi::GetDpiForWindow};

impl Controller {
    pub(super) fn candidate(
        &self,
        args: &Value,
    ) -> Result<(WidgetCatalogAppAppId, Option<Face>), String> {
        let id = app_id(args)?;
        let data = self.data.borrow();
        let data = data
            .as_ref()
            .ok_or("The desktop widget catalog is still loading.")?;
        if data.app(&id.0).is_none() {
            return Err("This app is unavailable.".into());
        }
        let face = if args["widget"].is_null() {
            if let Some(existing) = self
                .model
                .borrow()
                .items()
                .iter()
                .find(|pin| pin.app_id == id)
            {
                existing.widget.clone()
            } else {
                pins_model::default_face(data, &id.0)
            }
        } else {
            let face: Face = serde_json::from_value(args["widget"].clone())
                .map_err(|_| "Invalid widget face.")?;
            if !pins_model::declared(data, &id.0, &face) {
                return Err("This app did not declare that widget and size.".into());
            }
            Some(face)
        };
        Ok((id, face))
    }

    pub(super) fn pin(
        &self,
        owner: HWND,
        args: &Value,
        position: Option<POINT>,
    ) -> Result<(), String> {
        let (app_id, widget) = self.candidate(args)?;
        self.windows.widget_environment()?;
        let mut model = self.model.borrow_mut();
        let existing = model.items().iter().find(|pin| pin.app_id == app_id);
        let frame = match existing {
            Some(pin) if position.is_none() && pin.widget == widget => pin.frame,
            Some(pin) if position.is_none() => {
                let (width, height) = pins_model::size(widget.as_ref());
                let monitor = crate::win32::windows::monitor_of(owner)
                    .or_else(crate::win32::windows::monitor_at_cursor)
                    .ok_or("No desktop display is available.")?;
                let px = |logical| {
                    ((f64::from(logical) * f64::from(monitor.dpi.max(96))) / 96.0).round() as i32
                };
                let work = monitor.work;
                let width = px(width).min(work.width);
                let height = px(height).min(work.height);
                [
                    pin.frame[0].clamp(work.x, work.x + work.width - width),
                    pin.frame[1].clamp(work.y, work.y + work.height - height),
                    width,
                    height,
                ]
            }
            _ => frame_for(owner, position, widget.as_ref(), model.items())?,
        };
        let replacement = Pin {
            app_id,
            widget,
            frame,
        };
        if existing == Some(&replacement) {
            return Ok(());
        }
        let added = existing.is_none();
        model.put(replacement)?;
        self.changed();
        if added {
            // A newly pinned app may need an icon outside the launcher list.
            self.due.set(Instant::now());
            if self.pending.get() {
                self.sync_again.set(true);
            }
        }
        Ok(())
    }

    pub(super) fn finish_drag(&self) {
        let mut drag = self.drag.borrow_mut();
        let Some(active) = drag.as_ref() else { return };
        if active.since.elapsed() >= Duration::from_secs(30)
            || pin_input::escaped()
            || self.windows.document(active.token.surface()) != Some(active.token)
        {
            drag.take();
        } else if !pin_input::left_down()
            && let Some(done) = drag.take()
        {
            drop(done.ghost);
            if let Some(point) = desktop_drop()
                && point
                    .x
                    .abs_diff(done.start.x)
                    .max(point.y.abs_diff(done.start.y))
                    > 5
            {
                let _ = self.pin(done.owner, &done.args, Some(point));
            }
        }
    }

    pub(super) fn drag_card(
        &self,
        owner: HWND,
        start: POINT,
        id: &str,
        face: Option<&Face>,
    ) -> Result<Card, String> {
        let (env, locale) = self.windows.widget_environment()?;
        let data = self.data.borrow();
        let data = data.as_ref().ok_or("The widget catalog is unavailable.")?;
        let [_, _, width, height] =
            frame_for(owner, Some(start), face, self.model.borrow().items())?;
        let frame = RECT {
            left: start.x - width / 2,
            top: start.y - height / 2,
            right: start.x - width / 2 + width,
            bottom: start.y - height / 2 + height,
        };
        let html = super::super::presentation::html(data, id, face, locale);
        Card::create(
            &env,
            "Atd",
            frame,
            html,
            super::super::desktop_pins::Mode::Ghost,
            std::rc::Rc::new(|_, _| {}),
            std::rc::Rc::new(|error| eprintln!("Could not render pin drag: {error}")),
        )
        .map_err(|error| error.to_string())
    }

    pub(super) fn act(&self, action: Action) {
        match action {
            Action::Open(id, route)
                if self
                    .model
                    .borrow()
                    .items()
                    .iter()
                    .any(|pin| pin.app_id.0 == id) =>
            {
                let _ = self.windows.open_widget_app(&id, &route);
            }
            Action::Move(id, (owner, rect)) => self.move_card(&id, owner, rect),
            Action::Menu(id, (owner, point)) => self.menu(&id, owner, point),
            _ => {}
        }
    }

    fn move_card(&self, id: &str, hwnd: HWND, rect: RECT) {
        let current = self
            .model
            .borrow()
            .items()
            .iter()
            .find(|pin| pin.app_id.0 == id)
            .cloned();
        let Some(mut pin) = current else { return };
        let width = rect.right - rect.left;
        let height = rect.bottom - rect.top;
        if (pin.frame[2], pin.frame[3]) != (width, height)
            && let Some(data) = self.data.borrow().as_ref()
        {
            // SAFETY: The desktop pin supplies its own HWND from its move or DPI callback.
            let dpi = unsafe { GetDpiForWindow(hwnd) }.max(96);
            let logical = |pixels| f64::from(pixels) * 96.0 / f64::from(dpi);
            if let Some(family) =
                pins_model::family_for_frame(data, &pin, logical(width), logical(height))
                && let Some(face) = pin.widget.as_mut()
            {
                face.family = family;
            }
        }
        pin.frame = [rect.left, rect.top, width, height];
        if self.model.borrow_mut().put(pin).is_ok() {
            self.changed();
        }
    }

    fn menu(&self, id: &str, owner: HWND, point: POINT) {
        let Ok((_, locale)) = self.windows.widget_environment() else {
            return;
        };
        let cached = self.data.borrow().clone();
        let Some(data) = cached.as_ref() else { return };
        let Some(choice) = pin_menu::pick(owner, point, data, id, locale) else {
            return;
        };
        match choice {
            Choice::Open(previous) => {
                if self.windows.open_widget_app(id, "/").is_err()
                    && let Some(previous) = previous
                {
                    previous.restore(owner);
                }
            }
            Choice::Tile => {
                let current = self
                    .model
                    .borrow()
                    .items()
                    .iter()
                    .find(|item| item.app_id.0 == id)
                    .cloned();
                if let Some(mut pin) = current {
                    pin.widget = None;
                    if self.model.borrow_mut().put(pin).is_ok() {
                        self.changed();
                    }
                }
            }
            Choice::Widget(face) => {
                let _ = self.pin(owner, &json!({"appId":id,"widget":face}), None);
            }
            Choice::Remove => {
                if self.model.borrow_mut().remove(id).is_ok() {
                    self.changed();
                }
            }
        }
    }
}
