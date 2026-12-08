use super::*;
use crate::win32::{
    dpi_geometry::pixels,
    windows::{monitor_at_cursor, monitor_of},
};
impl ModuleWindows {
    pub(in crate::app::module_windows) fn refresh_overlay_environment(&self, display: bool) {
        window::refresh_all(self, display);
    }
}

impl Overlay {
    pub(crate) fn present(&self, card: Card, width: i32, height: i32) -> Result<(), String> {
        self.present_with_input(card, width, height, None)
    }
    pub(crate) fn present_with_input(
        &self,
        card: Card,
        width: i32,
        height: i32,
        input: Option<Input>,
    ) -> Result<(), String> {
        self.present_content(card, width, height, input, Content::Plain)
    }
    pub(crate) fn present_media(
        &self,
        card: Card,
        width: i32,
        height: i32,
        preview: media::Preview,
        zoom_percent: u16,
    ) -> Result<(), String> {
        self.present_content(
            card,
            width,
            height,
            None,
            Content::Media(preview, zoom_percent),
        )
    }
    pub(crate) fn present_content(
        &self,
        card: Card,
        width: i32,
        height: i32,
        input: Option<Input>,
        content: Content,
    ) -> Result<(), String> {
        if !self.current() || self.failed.get() {
            return Err("The overlay document is unavailable.".into());
        }
        if card.buttons.len() > 64 || card.body.len() > 4_000_000 {
            return Err("Overlay content limit exceeded.".into());
        }
        let appearance = self.windows.owner(self.document.surface())?.appearance;
        self.update_material(&appearance);
        self.cancel_edge_drag();
        let generation = self.generation.get().wrapping_add(1);
        self.generation.set(generation);
        self.action.take();
        if input
            .as_ref()
            .is_some_and(|i| i.submit_index >= card.buttons.len())
        {
            return Err("Invalid overlay input action.".into());
        }
        if input.is_none()
            || self
                .payload
                .borrow()
                .as_ref()
                .is_none_or(|old| old["identity"] != card.identity)
        {
            self.focus.restore(self.hwnd);
        }
        let mut value = serde_json::to_value(card).map_err(|e| e.to_string())?;
        if !matches!(content, Content::Media(..)) {
            self.media.take();
        }
        match content {
            Content::Media(preview, zoom) => {
                value["media"] = json!({"kind":preview.kind(),"zoomPercent":zoom.clamp(10,400)});
                if self
                    .media
                    .borrow()
                    .as_ref()
                    .is_none_or(|p| !p.same_source(&preview))
                {
                    self.media.replace(Some(preview));
                }
            }
            Content::Compose { draft_actions } => {
                value["draftActions"] = json!(draft_actions);
            }
            Content::Review {
                source,
                changes,
                note,
            } => {
                value["markdown"] = json!(true);
                value["review"] = json!({"source":source,"changes":changes,"note":note});
            }
            Content::Markdown => value["markdown"] = json!(true),
            Content::Activity(groups) => value["groups"] = json!(groups),
            Content::MiniPanel { mode, icons } => {
                value["miniMode"] = json!(mode);
                value["miniIcons"] = json!(icons);
            }
            Content::Plain => {}
        }
        self.set_style(&mut value);
        value["input"] = json!(input);
        if let Some(side) = self.place(width, height, true)? {
            value["edgeSide"] = json!(side);
        }
        self.requested_size.set(Some((width, height)));
        let locale = self.windows.locale();
        value["kind"] = json!("card");
        value["edge"] = json!(value["identity"] == "mini-panel");
        value["generation"] = json!(generation);
        value["dark"] = json!(appearance.dark);
        value["opaque"] = json!(appearance.reduce_transparency || appearance.high_contrast);
        value["language"] = json!(locale.renderer_language());
        value["labels"] = json!({
            "moreActions": locale.text("taskActivity.rowMore").unwrap_or("More actions"),
            "moveMiniPanel": locale.text("windows.miniPanel.move").unwrap_or("Move mini panel"),
            "original": locale.text("commandReview.original").unwrap_or("Original"),
        });
        self.payload.replace(Some(value));
        self.publish()
    }

    fn place(&self, width: i32, height: i32, raise: bool) -> Result<Option<&'static str>, String> {
        // Move the still-hidden window to the explicit physical pointer location before
        // querying its monitor. Work-area clamping below also handles negative origins.
        if let Position::Pointer(x, y) = self.position
            && self.bounds.get().is_none()
        {
            // SAFETY: This only positions our hidden window without activation or Z-order changes.
            unsafe {
                SetWindowPos(
                    self.hwnd,
                    None,
                    x,
                    y,
                    0,
                    0,
                    SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOSIZE,
                )
            }
            .map_err(|e| e.to_string())?;
        }
        let monitor =
            if self.bounds.get().is_some() || matches!(self.position, Position::Pointer(..)) {
                monitor_of(self.hwnd)
            } else {
                monitor_at_cursor()
            }
            .ok_or("Display is unavailable.")?;
        let docking = self.edge_placement(width, height);
        let edge_side = docking.as_ref().map(|place| place.side.label());
        let width = pixels(f64::from(width.clamp(10, 1100)), monitor.dpi).min(monitor.work.width);
        let height = pixels(f64::from(height.clamp(28, 760)), monitor.dpi).min(monitor.work.height);
        let inset = pixels(8.0, monitor.dpi);
        let left = match self.position {
            Position::Right => monitor.work.width - width,
            Position::Pointer(x, _) => {
                (x.saturating_sub(monitor.work.x) - width / 2).clamp(0, monitor.work.width - width)
            }
            _ => (monitor.work.width - width) / 2,
        };
        let top = match self.position {
            Position::Top => inset.min(monitor.work.height - height),
            Position::Pointer(_, y) => {
                (y.saturating_sub(monitor.work.y) + inset).clamp(0, monitor.work.height - height)
            }
            _ => (monitor.work.height - height) / 2,
        };
        let (left, top, width, height, dpi) = match docking {
            Some(place) => (place.left, place.top, place.width, place.height, place.dpi),
            None => (
                monitor.work.x + left,
                monitor.work.y + top,
                width,
                height,
                monitor.dpi,
            ),
        };
        // SAFETY: All positions are physical client pixels on the selected display.
        unsafe {
            SetWindowPos(
                self.hwnd,
                raise.then_some(HWND_TOPMOST),
                left,
                top,
                width,
                height,
                SWP_NOACTIVATE
                    | SWP_NOOWNERZORDER
                    | if raise {
                        SET_WINDOW_POS_FLAGS(0)
                    } else {
                        SWP_NOZORDER
                    },
            )
        }
        .map_err(|e| e.to_string())?;
        window::round(self.hwnd, width, height, pixels(16.0, dpi));
        self.bounds.set(Some((width, height)));
        self.revalidate_hover();
        Ok(edge_side)
    }

    fn revalidate_hover(&self) {
        if self.hovered.get() && !self.cursor_inside() {
            self.hovered.set(false);
        }
    }

    fn cursor_inside(&self) -> bool {
        let mut point = windows::Win32::Foundation::POINT::default();
        let mut rect = RECT::default();
        // SAFETY: Both out parameters stay local and self.hwnd is a live overlay window.
        unsafe {
            GetCursorPos(&mut point).is_ok()
                && GetWindowRect(self.hwnd, &mut rect).is_ok()
                && point.x >= rect.left
                && point.x < rect.right
                && point.y >= rect.top
                && point.y < rect.bottom
        }
    }

    pub(super) fn refresh_environment(&self, display: bool) {
        if !self.current() {
            return;
        }
        let Ok(owner) = self.windows.owner(self.document.surface()) else {
            return;
        };
        self.refresh_style();
        let appearance = owner.appearance;
        self.update_material(&appearance);
        let mut edge_side = None;
        if display
            && !self.dragging_edge()
            && let Some((width, height)) = self.requested_size.get()
            && self.payload.borrow().is_some()
            && let Ok(side) = self.place(width, height, false)
        {
            edge_side = side;
            if let Some(((width, height), composition)) =
                self.bounds.get().zip(self.composition.borrow().clone())
            {
                composition.resize(RECT {
                    left: 0,
                    top: 0,
                    right: width,
                    bottom: height,
                });
            }
        }
        let Some(message) = self.environment_message(&appearance, edge_side) else {
            return;
        };
        if self.visible.get()
            && let Some(web) = self.web.borrow().clone()
        {
            // Only paint metadata crosses to this overlay's locked local document on
            // its STA. The existing generation, input, Markdown and media resources stay live.
            let _ = content::post(&web, &message);
        }
    }

    fn environment_message(
        &self,
        appearance: &SystemAppearance,
        side: Option<&'static str>,
    ) -> Option<Value> {
        let mut payload = self.payload.borrow_mut();
        let payload = payload.as_mut()?;
        let dark = appearance.dark;
        let opaque = appearance.reduce_transparency || appearance.high_contrast;
        let side_changed = side.is_some_and(|side| payload["edgeSide"] != side);
        if !side_changed && payload["dark"] == dark && payload["opaque"] == opaque {
            return None;
        }
        payload["dark"] = json!(dark);
        payload["opaque"] = json!(opaque);
        if let Some(side) = side {
            payload["edgeSide"] = json!(side);
        }
        Some(json!({
            "kind":"appearance",
            "generation":self.generation.get(),
            "appearance":{"dark":dark,"opaque":opaque,"edgeSide":payload["edgeSide"]}
        }))
    }

    pub(crate) fn hovered(&self) -> bool {
        self.ready() && self.hovered.get()
    }
    pub(crate) fn take_action(&self) -> Option<usize> {
        self.take_submission()
            .and_then(|(index, text)| text.is_none().then_some(index))
    }
    pub(crate) fn take_submission(&self) -> Option<(usize, Option<String>)> {
        let action = self.action.take();
        self.ready().then_some(action).flatten()
    }
}

impl crate::app::module_windows::capture_delivery::first_paint::Surface for Overlay {
    fn available(&self) -> bool {
        self.available()
    }

    fn painted(&self) -> bool {
        self.ready()
    }

    fn dismiss(&self) {
        self.hide();
    }
}
