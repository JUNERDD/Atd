use super::{
    State,
    canvas::area,
    controls::{Action, Controls, write},
    history::{Style, Tool},
    labels::label,
    style_menu,
};
use windows::Win32::{
    Foundation::{HWND, RECT, WPARAM},
    UI::{Controls::EM_SETREADONLY, Input::KeyboardAndMouse::EnableWindow, WindowsAndMessaging::*},
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum SensitiveScanState {
    Clear,
    Blocked,
    Unresolved,
    Scanning,
    Preview,
}

impl SensitiveScanState {
    pub(super) fn resolve(
        preview: bool,
        scanning: bool,
        unresolved: bool,
        output_blocked: bool,
    ) -> Self {
        if preview {
            Self::Preview
        } else if scanning {
            Self::Scanning
        } else if unresolved {
            Self::Unresolved
        } else if output_blocked {
            Self::Blocked
        } else {
            Self::Clear
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum TextBarMode {
    Hidden,
    Annotating,
    Reading,
    ReadingReady,
    ReadingBusy,
}

impl TextBarMode {
    pub(super) fn resolve(
        annotating: bool,
        reading: bool,
        text_ready: bool,
        text_busy: bool,
    ) -> Self {
        if annotating {
            Self::Annotating
        } else if text_busy {
            Self::ReadingBusy
        } else if reading {
            if text_ready {
                Self::ReadingReady
            } else {
                Self::Reading
            }
        } else {
            Self::Hidden
        }
    }

    fn is_reading(self) -> bool {
        matches!(self, Self::Reading | Self::ReadingReady | Self::ReadingBusy)
    }
}

impl State {
    pub(super) fn layout(&self, hwnd: HWND) {
        let data = self.data.borrow();
        if let Some(controls) = self.controls.borrow_mut().as_mut() {
            let (remote_text, remote_commands) = self.remote.get();
            let exportable = data.history.can_export();
            controls.layout(
                hwnd,
                data.style,
                Context {
                    tool: data.tool,
                    can_undo: data.history.can_undo(),
                    can_redo: data.history.can_redo(),
                    can_scroll: data.history.scroll_review().is_some(),
                    has_language_picker: data.selection.language,
                    command_ready: remote_commands && exportable && data.selection.export_idle(),
                    sensitive: SensitiveScanState::resolve(
                        data.selection.preview().is_some(),
                        data.selection.busy(),
                        data.history.review.unresolved(),
                        data.history.review.blocks_output(),
                    ),
                    text_bar: TextBarMode::resolve(
                        data.annotation.is_some(),
                        data.selection.active,
                        remote_text && exportable && data.selection.ready(),
                        self.text_session.borrow().busy(),
                    ),
                },
            );
        }
        Self::invalidate(hwnd);
    }
}

pub(super) struct Context {
    pub tool: Tool,
    pub can_undo: bool,
    pub can_redo: bool,
    pub can_scroll: bool,
    pub has_language_picker: bool,
    pub command_ready: bool,
    pub sensitive: SensitiveScanState,
    pub text_bar: TextBarMode,
}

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
        let reading = context.text_bar.is_reading();
        for button in &self.buttons {
            if button.icon {
                place(button.hwnd, next, y + 6, width, width, true);
                next += width + 2;
                let enabled = match button.action {
                    Action::Long => context.can_scroll,
                    Action::Undo => context.can_undo,
                    Action::Redo => context.can_redo,
                    Action::Save | Action::Pin => context.sensitive == SensitiveScanState::Clear,
                    _ => true,
                };
                // SAFETY: Each child is a live control belonging to the current editor.
                unsafe {
                    let _ = EnableWindow(button.hwnd, enabled);
                }
            } else {
                let (show, w) = match button.action {
                    Action::Color | Action::Size => (!reading, 74),
                    Action::Font => (context.tool == Tool::Text && !reading, 95),
                    Action::AddText => (context.text_bar == TextBarMode::Annotating, 92),
                    Action::PreviewSensitive => (
                        context.text_bar != TextBarMode::Annotating
                            && matches!(
                                context.sensitive,
                                SensitiveScanState::Clear
                                    | SensitiveScanState::Blocked
                                    | SensitiveScanState::Unresolved
                            )
                            && !context.has_language_picker,
                        182,
                    ),
                    Action::CancelSensitive => (
                        matches!(
                            context.sensitive,
                            SensitiveScanState::Scanning
                                | SensitiveScanState::Unresolved
                                | SensitiveScanState::Preview
                        ),
                        172,
                    ),
                    Action::ApplySensitive => {
                        (context.sensitive == SensitiveScanState::Preview, 106)
                    }
                    Action::UseText => (context.text_bar == TextBarMode::ReadingReady, 132),
                    Action::RunCommand => (
                        context.command_ready
                            && !matches!(
                                context.text_bar,
                                TextBarMode::Annotating | TextBarMode::ReadingBusy
                            ),
                        108,
                    ),
                    Action::CancelText => (context.text_bar == TextBarMode::ReadingBusy, 132),
                    Action::Language => (context.has_language_picker, 170),
                    _ => (false, 0),
                };
                if show {
                    let label = match button.action {
                        Action::Color => {
                            style_menu::color_name(self.locale, style.color).to_owned()
                        }
                        Action::Font => style.font.name().to_owned(),
                        Action::Size => format!(
                            "{} {}",
                            self.locale.text("capture.size").unwrap_or("Size"),
                            if context.tool == Tool::Text {
                                style.text_size
                            } else {
                                style.width
                            }
                        ),
                        Action::PreviewSensitive
                            if context.sensitive == SensitiveScanState::Unresolved =>
                        {
                            self.locale
                                .text("windows.capture.editor.retrySensitive")
                                .unwrap_or_default()
                                .to_owned()
                        }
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
            context.text_bar != TextBarMode::Hidden,
        );
        // SAFETY: Only this local native field is adjusted. OCR results are display-only.
        unsafe {
            SendMessageW(
                self.text,
                EM_SETREADONLY,
                Some(WPARAM(usize::from(reading))),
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
