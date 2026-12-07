use self::labels::STYLE;
use super::{
    canvas::fill,
    glyph,
    history::{Color, Style, Tool},
};
use ai_win_core::localization::Locale;
use std::ffi::c_void;
use windows::{
    Win32::{
        Foundation::{COLORREF, HWND, LPARAM, RECT, WPARAM},
        Graphics::Gdi::*,
        System::LibraryLoader::GetModuleHandleW,
        UI::{Controls::DRAWITEMSTRUCT, WindowsAndMessaging::*},
    },
    core::{HSTRING, PCWSTR, w},
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Action {
    Tool(Tool),
    Undo,
    Redo,
    Ocr,
    Long,
    Cancel,
    Pin,
    Save,
    Color,
    Font,
    Size,
    AddText,
    Language,
    PreviewSensitive,
    ApplySensitive,
    UseText,
    CancelText,
    RunCommand,
}

const TOOLS: [Tool; 11] = [
    Tool::Crop,
    Tool::Rectangle,
    Tool::Ellipse,
    Tool::Arrow,
    Tool::Line,
    Tool::Pen,
    Tool::Highlight,
    Tool::Text,
    Tool::Mosaic,
    Tool::Spotlight,
    Tool::Number,
];
const FINISH: [Action; 3] = [Action::Cancel, Action::Pin, Action::Save];
pub(super) const COLORS: [Color; 7] = [
    [66, 62, 242],
    [250, 120, 28],
    [90, 176, 41],
    [24, 206, 248],
    [251; 3],
    [20; 3],
    [222, 96, 165],
];
pub(super) const BOTTOM: i32 = 112;
const TEXT_INPUT: usize = 701;
const STATUS: usize = 702;
const BUTTON_START: usize = 100;

struct Button {
    hwnd: HWND,
    action: Action,
    icon: bool,
}

pub(super) struct Controls {
    buttons: Vec<Button>,
    text: HWND,
    status: HWND,
    locale: Locale,
    font: HFONT,
    pub strip: RECT,
}

impl Controls {
    #[cfg(test)]
    pub(super) fn fixture_button(&self, action: Action) -> Option<HWND> {
        self.buttons
            .iter()
            .find(|button| button.action == action)
            .map(|button| button.hwnd)
    }

    pub fn open(hwnd: HWND, locale: Locale, can_scroll: bool) -> Result<Self, String> {
        let mut controls = Self {
            buttons: Vec::new(),
            text: HWND::default(),
            status: HWND::default(),
            locale,
            font: HFONT::default(),
            strip: RECT::default(),
        };
        // SAFETY: This owned Win32 font is kept until child windows are destroyed.
        controls.font = unsafe {
            CreateFontW(
                -16,
                0,
                0,
                0,
                400,
                0,
                0,
                0,
                DEFAULT_CHARSET,
                OUT_DEFAULT_PRECIS,
                CLIP_DEFAULT_PRECIS,
                ANTIALIASED_QUALITY,
                0,
                w!("Segoe UI"),
            )
        };
        let actions = TOOLS
            .map(Action::Tool)
            .into_iter()
            .chain([Action::Undo, Action::Redo, Action::Ocr])
            .chain(can_scroll.then_some(Action::Long))
            .chain(FINISH);
        for action in actions {
            controls.add(hwnd, action, true)?;
        }
        for action in STYLE {
            controls.add(hwnd, action, false)?;
        }
        controls.text = child(
            hwnd,
            w!("EDIT"),
            "",
            TEXT_INPUT,
            WS_TABSTOP | WS_BORDER | WINDOW_STYLE(ES_AUTOHSCROLL as u32),
        )?;
        controls.status = child(hwnd, w!("STATIC"), "", STATUS, WINDOW_STYLE::default())?;
        controls.set_font(controls.text);
        controls.set_font(controls.status);
        // SAFETY: This fixed numeric control message limits the editor to 512 UTF-16 units.
        unsafe {
            SendMessageW(controls.text, 0x00c5, Some(WPARAM(512)), None);
        }
        Ok(controls)
    }

    fn add(&mut self, hwnd: HWND, action: Action, icon: bool) -> Result<(), String> {
        let style = if icon {
            WINDOW_STYLE(BS_OWNERDRAW as u32)
        } else {
            WINDOW_STYLE(BS_PUSHBUTTON as u32)
        };
        let child = child(
            hwnd,
            w!("BUTTON"),
            label(self.locale, action),
            BUTTON_START + self.buttons.len(),
            WS_TABSTOP | style,
        )?;
        self.set_font(child);
        self.buttons.push(Button {
            hwnd: child,
            action,
            icon,
        });
        Ok(())
    }

    fn set_font(&self, hwnd: HWND) {
        if !self.font.is_invalid() {
            // SAFETY: The font is owned by the parent and retained until this window is destroyed.
            unsafe {
                SendMessageW(
                    hwnd,
                    WM_SETFONT,
                    Some(WPARAM(self.font.0 as usize)),
                    Some(LPARAM(1)),
                );
            }
        }
    }

    pub fn button_rect(&self, action: Action) -> Option<RECT> {
        let button = self.buttons.iter().find(|button| button.action == action)?;
        let mut rect = RECT::default();
        // SAFETY: This queries a live button owned by the editor.
        unsafe { GetWindowRect(button.hwnd, &mut rect) }.ok()?;
        Some(rect)
    }

    pub fn has_button(&self, hwnd: HWND) -> bool {
        self.buttons.iter().any(|button| button.hwnd == hwnd)
    }

    pub fn action(&self, id: usize, source: HWND) -> Option<Action> {
        let button = self.buttons.get(id.checked_sub(BUTTON_START)?)?;
        (button.hwnd == source).then_some(button.action)
    }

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
        let mask = match action {
            Action::Tool(tool) => glyph::tool(tool),
            Action::Undo => include_bytes!("glyphs/undo-2.alpha"),
            Action::Redo => include_bytes!("glyphs/redo-2.alpha"),
            Action::Ocr => include_bytes!("glyphs/scan-text.alpha"),
            Action::Long => include_bytes!("glyphs/list-ordered.alpha"),
            Action::Cancel => include_bytes!("glyphs/x.alpha"),
            Action::Pin => include_bytes!("glyphs/pin.alpha"),
            Action::Save => include_bytes!("glyphs/check.alpha"),
            _ => return false,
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
        let foreground = if item.itemState.0 & 4 != 0 {
            106
        } else if primary {
            32
        } else {
            234
        };
        // SAFETY: The native owner-draw event provides a live DC and client coordinates.
        unsafe {
            fill(item.hDC, item.rcItem, COLORREF(0x00282828));
            glyph::Icon {
                mask,
                foreground,
                background,
            }
            .draw(item.hDC, item.rcItem);
            if item.itemState.0 & 16 != 0 {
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

    pub fn status(&self, status: &str) {
        write(self.status, status);
    }
    pub fn result_text(&self, value: &str) {
        write(self.text, value);
    }
    pub fn focus_text(&self) {
        // SAFETY: This child belongs to the editor and is shown when editing text.
        unsafe {
            let _ = windows::Win32::UI::Input::KeyboardAndMouse::SetFocus(Some(self.text));
        }
    }
    pub fn value(&self) -> String {
        let mut units = [0; 513];
        // SAFETY: Reading the editor's own native field uses a bounded, initialized buffer.
        let len = unsafe { GetWindowTextW(self.text, &mut units) }.max(0) as usize;
        String::from_utf16_lossy(&units[..len])
    }
}

impl Drop for Controls {
    fn drop(&mut self) {
        if !self.font.is_invalid() {
            // SAFETY: The editor destroys or closes its child controls before dropping this font.
            let _ = unsafe { DeleteObject(HGDIOBJ(self.font.0)) };
        }
    }
}

fn child(
    hwnd: HWND,
    class: PCWSTR,
    label: &str,
    id: usize,
    flags: WINDOW_STYLE,
) -> Result<HWND, String> {
    let caption = HSTRING::from(label);
    // SAFETY: These fixed standard-control classes and owned labels are valid for CreateWindowExW.
    unsafe {
        let instance = GetModuleHandleW(None).map_err(|err| err.to_string())?;
        CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            class,
            PCWSTR(caption.as_ptr()),
            WS_CHILD | flags,
            0,
            0,
            1,
            1,
            Some(hwnd),
            Some(HMENU(id as *mut c_void)),
            Some(windows::Win32::Foundation::HINSTANCE(instance.0)),
            None,
        )
    }
    .map_err(|err| err.to_string())
}

fn write(hwnd: HWND, value: &str) {
    let value = HSTRING::from(value);
    // SAFETY: The local Win32 control copies the input during this call.
    let _ = unsafe { SetWindowTextW(hwnd, PCWSTR(value.as_ptr())) };
}

pub(super) fn localized(locale: Locale, en: &'static str, zh: &'static str) -> &'static str {
    if locale == Locale::SimplifiedChinese {
        zh
    } else {
        en
    }
}

#[path = "layout.rs"]
mod layout;
pub(super) use layout::Context;

#[path = "labels.rs"]
mod labels;
use labels::label;
