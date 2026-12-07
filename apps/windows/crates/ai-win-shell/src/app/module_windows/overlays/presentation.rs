use super::*;
use crate::win32::{
    dpi_geometry::pixels,
    windows::{monitor_at_cursor, monitor_of},
};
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
        let appearance = self.windows.owner(self.document.surface())?.appearance;
        self.update_material(&appearance);
        self.cancel_edge_drag();
        let docking = self.edge_placement(width, height);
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
        value["input"] = json!(input);
        if let Some(place) = &docking {
            value["edgeSide"] = json!(place.side.label());
        }
        value["edge"] = json!(value["identity"] == "mini-panel");
        value["generation"] = json!(generation);
        value["dark"] = json!(appearance.dark);
        value["opaque"] = json!(appearance.reduce_transparency || appearance.high_contrast);
        value["language"] = json!(self.windows.locale().renderer_language());
        self.payload.replace(Some(value));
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
            Position::Top => inset,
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
                Some(HWND_TOPMOST),
                left,
                top,
                width,
                height,
                SWP_NOACTIVATE | SWP_NOOWNERZORDER,
            )
        }
        .map_err(|e| e.to_string())?;
        window::round(self.hwnd, width, height, pixels(16.0, dpi));
        self.bounds.set(Some((width, height)));
        self.publish()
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
