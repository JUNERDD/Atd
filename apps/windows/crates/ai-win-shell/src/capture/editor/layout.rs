use super::super::canvas::area;
use super::{Action, Controls, Style, Tool, label, localized, write};
use windows::Win32::{
    Foundation::{HWND, RECT, WPARAM},
    UI::WindowsAndMessaging::*,
};

impl Controls {
    pub fn layout(&mut self, hwnd: HWND, style: Style, context: Context) {
        let client = area(hwnd);
        let count = self.buttons.iter().filter(|b| b.icon).count() as i32;
        let width = ((client.right - 36) / count - 2).clamp(16, 28);
        let strip_width = count * (width + 2) + 12;
        let x = (client.right - strip_width) / 2;
        let y = (client.bottom - 103).max(2);
        self.strip = RECT {
            left: x,
            top: y,
            right: x + strip_width,
            bottom: y + width + 12,
        };
        let mut next = x + 6;
        let style_y = y + width + 17;
        let mut style_x = 10;
        for button in &self.buttons {
            if button.icon {
                place(button.hwnd, next, y + 6, width, width, true);
                next += width + 2;
                let enabled = match button.action {
                    Action::Long => context.can_scroll,
                    Action::Undo => context.undo,
                    Action::Redo => context.redo,
                    Action::Save | Action::Pin => !context.output_blocked,
                    _ => true,
                };
                // SAFETY: Each child is a live control belonging to the current editor.
                unsafe {
                    let _ = windows::Win32::UI::Input::KeyboardAndMouse::EnableWindow(
                        button.hwnd,
                        enabled,
                    );
                }
            } else {
                let (show, w) = match button.action {
                    Action::Color | Action::Size => (!context.reading, 74),
                    Action::Font => (context.tool == Tool::Text && !context.reading, 95),
                    Action::AddText => (context.text_pending, 92),
                    Action::PreviewSensitive => (
                        !context.text_pending
                            && !context.scanning
                            && !context.sensitive_preview
                            && !context.language,
                        182,
                    ),
                    Action::CancelSensitive => {
                        (context.scan_unresolved || context.sensitive_preview, 172)
                    }
                    Action::ApplySensitive => (context.sensitive_preview, 106),
                    Action::UseText => (context.text_ready && !context.text_busy, 132),
                    Action::RunCommand => (
                        context.command_ready && !context.text_busy && !context.text_pending,
                        108,
                    ),
                    Action::CancelText => (context.text_busy, 132),
                    Action::Language => (context.language, 170),
                    _ => (false, 0),
                };
                if show {
                    let label = match button.action {
                        Action::Color => {
                            super::super::style_menu::color_name(self.locale, style.color)
                                .to_owned()
                        }
                        Action::Font => style.font.name().to_owned(),
                        Action::Size => format!(
                            "{} {}",
                            localized(self.locale, "Size", "大小"),
                            if context.tool == Tool::Text {
                                style.text_size
                            } else {
                                style.width
                            }
                        ),
                        Action::PreviewSensitive if context.scan_unresolved => localized(
                            self.locale,
                            "Retry sensitive-area check",
                            "重试敏感区域检查",
                        )
                        .to_owned(),
                        _ => label(self.locale, button.action).to_owned(),
                    };
                    write(button.hwnd, &label);
                    place(button.hwnd, style_x, style_y, w, 24, true);
                    style_x += w + 4;
                } else {
                    place(button.hwnd, 0, 0, 0, 0, false);
                }
            }
        }
        place(
            self.text,
            style_x,
            style_y,
            (client.right - style_x - 14).clamp(60, 370),
            24,
            context.text_pending || context.reading,
        );
        // SAFETY: Only this local native field is adjusted. OCR results are display-only.
        unsafe {
            SendMessageW(
                self.text,
                0x00cf,
                Some(WPARAM(usize::from(context.reading))),
                None,
            );
        }
        place(
            self.status,
            14,
            client.bottom - 19,
            (client.right - 28).max(1),
            18,
            true,
        );
    }
}

fn place(hwnd: HWND, x: i32, y: i32, w: i32, h: i32, visible: bool) {
    // SAFETY: Layout only moves children owned by the editor without taking keyboard focus.
    unsafe {
        let _ = SetWindowPos(
            hwnd,
            None,
            x,
            y,
            w,
            h,
            SWP_NOZORDER
                | SWP_NOACTIVATE
                | if visible {
                    SWP_SHOWWINDOW
                } else {
                    SWP_HIDEWINDOW
                },
        );
    }
}

pub(in crate::capabilities::surfaces::capture::editor) struct Context {
    pub tool: Tool,
    pub undo: bool,
    pub can_scroll: bool,
    pub redo: bool,
    pub text_pending: bool,
    pub reading: bool,
    pub language: bool,
    pub scanning: bool,
    pub sensitive_preview: bool,
    pub output_blocked: bool,
    pub scan_unresolved: bool,
    pub text_ready: bool,
    pub command_ready: bool,
    pub text_busy: bool,
}
