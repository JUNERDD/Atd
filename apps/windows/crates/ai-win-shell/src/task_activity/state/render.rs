use super::super::card::{Content, present};
use super::*;
use crate::app::module_windows::overlays::Content as OverlayContent;
impl Controller {
    pub(super) fn render(&self) {
        let mut slot = self.view.borrow_mut();
        let Some(view) = slot.as_mut() else { return };
        let state = self.state.borrow();
        let online = state.online(self.relay.endpoint().as_ref());
        let stopping: HashSet<_> = state.stopping.keys().cloned().collect();
        let rendered = present(Content {
            snapshot: state.service.as_ref().map(|service| &service.snapshot),
            page: &view.page,
            locale: self.windows.locale(),
            online,
            busy: state.pending.is_some(),
            note: state.note,
            read: &state.read,
            answered: &state.answered,
            stopping: &stopping,
        });
        let stamp = serde_json::to_string(&(&rendered.card, &rendered.groups, &rendered.input))
            .unwrap_or_default();
        if view.last.as_ref() == Some(&stamp) && view.actions == rendered.actions {
            return;
        }
        view.actions = rendered.actions;
        if view
            .overlay
            .present_content(
                rendered.card,
                350,
                rendered.height,
                rendered.input,
                OverlayContent::Activity(rendered.groups),
            )
            .is_ok()
        {
            view.last = Some(stamp);
        } else if let Some(view) = slot.take() {
            view.overlay.hide();
        }
    }
}
