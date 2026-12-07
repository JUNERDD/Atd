use super::{Action, State, controls::COLORS, history::Tool, text::Font};
use ai_win_core::localization::Locale;
use windows::{
    Win32::{
        Foundation::{HWND, RECT},
        UI::WindowsAndMessaging::*,
    },
    core::{HSTRING, PCWSTR},
};

pub(super) fn color_name(locale: Locale, color: [u8; 3]) -> &'static str {
    let keys = [
        "capture.color.red",
        "capture.color.blue",
        "capture.color.green",
        "capture.color.yellow",
        "capture.color.white",
        "capture.color.black",
        "windows.capture.color.pink",
    ];
    let index = COLORS
        .iter()
        .position(|&entry| entry == color)
        .unwrap_or_default();
    locale.text(keys[index]).unwrap_or_default()
}

impl State {
    pub(super) fn choose_style(&self, hwnd: HWND, action: Action) {
        let button = self
            .controls
            .borrow()
            .as_ref()
            .and_then(|controls| controls.button_rect(action));
        let Some(button) = button else { return };
        let (tool, style) = {
            let data = self.data.borrow();
            (data.tool, data.style)
        };
        let mut next = style;
        match action {
            Action::Color => {
                let labels = COLORS.map(|color| color_name(self.locale, color).to_owned());
                let current = COLORS.iter().position(|&color| color == style.color);
                if let Some(index) = choose(hwnd, button, &labels, current) {
                    next.color = COLORS[index];
                }
            }
            Action::Font => {
                let fonts = [Font::Ui, Font::Serif, Font::Mono];
                let labels = fonts.map(|font| font.name().to_owned());
                let current = fonts
                    .iter()
                    .position(|font| font.name() == style.font.name());
                if let Some(index) = choose(hwnd, button, &labels, current) {
                    next.font = fonts[index];
                }
            }
            Action::Size if tool == Tool::Text => {
                next.text_size = size(hwnd, button, style.text_size, [18, 24, 28, 36, 48]);
            }
            Action::Size => {
                next.width = size(hwnd, button, style.width, [2, 4, 8, 12, 16]);
            }
            _ => {}
        }
        self.data.borrow_mut().style = next;
        self.layout(hwnd);
    }
}

fn size(hwnd: HWND, button: RECT, before: i32, options: [i32; 5]) -> i32 {
    let labels = options.map(|value| format!("{value} px"));
    let current = options.iter().position(|&value| value == before);
    choose(hwnd, button, &labels, current).map_or(before, |index| options[index])
}

fn choose(hwnd: HWND, button: RECT, choices: &[String], selected: Option<usize>) -> Option<usize> {
    // SAFETY: Every choice is fixed, copied into a temporary popup menu owned by this STA.
    unsafe {
        let menu = Menu(CreatePopupMenu().ok()?);
        for (index, label) in choices.iter().enumerate() {
            let label = HSTRING::from(label);
            let checked = if selected == Some(index) {
                MF_CHECKED
            } else {
                MF_UNCHECKED
            };
            AppendMenuW(
                menu.0,
                MF_STRING | checked,
                index + 1,
                PCWSTR(label.as_ptr()),
            )
            .ok()?;
        }
        let action = TrackPopupMenu(
            menu.0,
            TPM_RETURNCMD | TPM_NONOTIFY,
            button.left,
            button.bottom,
            None,
            hwnd,
            None,
        )
        .0 as usize;
        action.checked_sub(1).filter(|&index| index < choices.len())
    }
}

struct Menu(HMENU);
impl Drop for Menu {
    fn drop(&mut self) {
        // SAFETY: This popup was created on the calling STA and has finished tracking.
        let _ = unsafe { DestroyMenu(self.0) };
    }
}
