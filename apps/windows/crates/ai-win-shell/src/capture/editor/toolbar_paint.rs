use super::{
    canvas::fill,
    controls::{Action, BUTTON_START, Controls},
    glyph,
    history::{Style, Tool},
};
use windows::Win32::{
    Foundation::{COLORREF, RECT},
    Graphics::Gdi::DrawFocusRect,
    UI::Controls::{DRAWITEMSTRUCT, ODS_DISABLED, ODS_FOCUS},
};

const TOOLBAR_BG: COLORREF = COLORREF(0x00282828);

impl Controls {
    pub fn owner_draw(&self, item: &DRAWITEMSTRUCT, tool: Tool, style: Style) -> bool {
        let Some(index) = (item.CtlID as usize).checked_sub(BUTTON_START) else {
            return false;
        };
        let Some(button) = self
            .buttons
            .get(index)
            .filter(|button| button.hwnd == item.hwndItem && button.icon)
        else {
            return false;
        };
        let action = button.action;
        let Some(mask) = glyph::action(action) else {
            return false;
        };
        let primary = action == Action::Save;
        let active = action == Action::Tool(tool);
        let background = if active {
            [252, 129, 17]
        } else if primary {
            [224; 3]
        } else {
            [40; 3]
        };
        let foreground = if item.itemState.0 & ODS_DISABLED.0 != 0 {
            106
        } else if primary {
            32
        } else {
            234
        };
        // SAFETY: The native owner-draw event provides a live DC and client coordinates.
        unsafe {
            fill(item.hDC, item.rcItem, TOOLBAR_BG);
            glyph::Icon {
                mask,
                foreground,
                background,
            }
            .draw(item.hDC, item.rcItem);
            if item.itemState.0 & ODS_FOCUS.0 != 0 {
                let _ = DrawFocusRect(item.hDC, &item.rcItem);
            }
            if action == Action::Tool(Tool::Text) && active {
                let [b, g, r] = style.color;
                let inset = RECT {
                    left: item.rcItem.left + 4,
                    top: item.rcItem.bottom - 3,
                    right: item.rcItem.right - 4,
                    bottom: item.rcItem.bottom - 1,
                };
                fill(
                    item.hDC,
                    inset,
                    COLORREF(u32::from(r) | (u32::from(g) << 8) | (u32::from(b) << 16)),
                );
            }
        }
        true
    }
}
