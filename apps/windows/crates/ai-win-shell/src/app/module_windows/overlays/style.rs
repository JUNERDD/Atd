use super::{ModuleWindows, Overlay, SurfaceRole, content, window};
use serde_json::{Value, json};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(in crate::app::module_windows) struct ResultStyle {
    glow: bool,
    markdown: bool,
}
impl Default for ResultStyle {
    fn default() -> Self {
        Self {
            glow: true,
            markdown: true,
        }
    }
}
impl ModuleWindows {
    pub(crate) fn set_result_style(&self, glow: bool, markdown: bool) {
        if self.role != SurfaceRole::Surfaces {
            return;
        }
        let next = ResultStyle { glow, markdown };
        if self.shared.borrow().rendering == next {
            return;
        }
        self.shared.borrow_mut().rendering = next;
        window::refresh_all(self, false);
    }
}
impl Overlay {
    pub(super) fn set_style(&self, payload: &mut Value) {
        let state = self.windows.shared.borrow().rendering;
        payload["glow"] = json!(state.glow);
        payload["formatAnswer"] = json!(state.markdown);
    }
    pub(super) fn refresh_style(&self) {
        let mut slot = self.payload.borrow_mut();
        let Some(payload) = slot.as_mut() else {
            return;
        };
        let state = self.windows.shared.borrow().rendering;
        if payload["glow"] == state.glow && payload["formatAnswer"] == state.markdown {
            return;
        }
        self.set_style(payload);
        if self.visible.get()
            && let Some(web) = self.web.borrow().clone()
        {
            let _ = content::post(
                &web,
                &json!({"kind":"preferences","generation":self.generation.get(),"preferences":{"glow":state.glow,"formatAnswer":state.markdown}}),
            );
        }
    }
}
