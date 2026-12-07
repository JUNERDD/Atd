//! The standard User32 dialog is the recovery surface if the WebView cannot paint.
mod folder;
pub(super) mod save;
pub(crate) use folder::{FolderOwner, WritableFolder, choose_folder};

use super::model::Action;
use crate::app::module_windows::overlays::protect;
use windows::Win32::{
    Foundation::{HWND, LPARAM, WPARAM},
    UI::WindowsAndMessaging::*,
};

const FIRST_ACTION: usize = 100;
const EXPIRED: isize = 1;
const TIMER: usize = 1;

pub(super) fn choose(
    owner: HWND,
    title: &str,
    body: &str,
    buttons: &[(Action, &str)],
    interrupt: &dyn Fn() -> bool,
) -> Result<Option<Action>, ()> {
    if interrupt() {
        return Ok(None);
    }
    let template = Template::build(title, body, buttons);
    let context = Context {
        interrupt,
        buttons: buttons.len(),
        cancel: buttons
            .iter()
            .position(|(action, _)| *action == Action::Cancel),
    };
    // SAFETY: This call borrows the DWORD-aligned dialog template and the context only
    // during its synchronous modal loop on the same STA as the verified owner.
    let result = unsafe {
        DialogBoxIndirectParamW(
            None,
            template.as_ptr().cast(),
            Some(owner),
            Some(message),
            LPARAM((&raw const context) as isize),
        )
    };
    if result < 0 {
        return Err(());
    }
    Ok(usize::try_from(result)
        .ok()
        .and_then(|id| id.checked_sub(FIRST_ACTION))
        .and_then(|index| buttons.get(index).map(|(action, _)| *action)))
}

struct Context<'a> {
    interrupt: &'a dyn Fn() -> bool,
    buttons: usize,
    cancel: Option<usize>,
}

unsafe extern "system" fn message(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> isize {
    // SAFETY: The pointer is passed by choose on this STA and stored only on this
    // dialog. EndDialog closes it before choose's borrowed context can go away.
    unsafe {
        if msg == WM_INITDIALOG {
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, lp.0);
            let context = &*(lp.0 as *const Context<'_>);
            if (context.interrupt)() {
                let _ = EndDialog(hwnd, EXPIRED);
            } else if protect(hwnd).is_err() || SetTimer(Some(hwnd), TIMER, 100, None) == 0 {
                let _ = EndDialog(hwnd, -1);
            }
            return 1;
        }
        let context = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const Context<'_>;
        let Some(context) = context.as_ref() else {
            return 0;
        };
        match msg {
            WM_TIMER if wp.0 == TIMER => {
                if (context.interrupt)() {
                    let _ = EndDialog(hwnd, EXPIRED);
                }
                1
            }
            WM_COMMAND if wp.0 >> 16 == 0 => match wp.0 & 0xffff {
                id if (FIRST_ACTION..FIRST_ACTION + context.buttons).contains(&id) => {
                    let _ = EndDialog(hwnd, id as isize);
                    1
                }
                id if id == IDCANCEL.0 as usize => cancel(hwnd, context),
                _ => 0,
            },
            WM_CLOSE => cancel(hwnd, context),
            _ => 0,
        }
    }
}

fn cancel(hwnd: HWND, context: &Context<'_>) -> isize {
    if let Some(index) = context.cancel {
        // SAFETY: The current callback owns this live modal dialog.
        unsafe {
            let _ = EndDialog(hwnd, (FIRST_ACTION + index) as isize);
        }
    }
    1
}

struct Template(Vec<u16>);

impl Template {
    fn build(title: &str, body: &str, buttons: &[(Action, &str)]) -> Vec<u32> {
        const WIDTH: i16 = 298;
        let style = WS_POPUP.0 | WS_CAPTION.0 | (DS_MODALFRAME | DS_SETFONT | DS_CENTER) as u32;
        let mut t = Self(Vec::new());
        t.dword(style);
        t.dword(0);
        // DLGTEMPLATE fixed layout. Coordinates are system dialog units.
        t.0.extend([1 + buttons.len() as u16, 0, 0, WIDTH as u16, 96, 0, 0]);
        t.string(title);
        t.0.push(9);
        t.string("Segoe UI");
        t.item(
            WS_CHILD.0 | WS_VISIBLE.0,
            [12, 12, WIDTH - 24, 47],
            u16::MAX,
            0x82,
            body,
        );
        for (index, (action, label)) in buttons.iter().enumerate() {
            let style = WS_CHILD.0 | WS_VISIBLE.0 | WS_TABSTOP.0;
            let style = if *action == Action::Save {
                style | BS_DEFPUSHBUTTON as u32
            } else {
                style
            };
            let x = WIDTH - 12 - 77 * (buttons.len() - index) as i16;
            t.item(
                style,
                [x, 69, 71, 16],
                (FIRST_ACTION + index) as u16,
                0x80,
                label,
            );
        }
        t.align();
        t.0.as_chunks::<2>()
            .0
            .iter()
            .map(|words| u32::from(words[0]) | (u32::from(words[1]) << 16))
            .collect()
    }

    fn align(&mut self) {
        if !self.0.len().is_multiple_of(2) {
            self.0.push(0);
        }
    }

    fn dword(&mut self, value: u32) {
        self.0.extend([value as u16, (value >> 16) as u16]);
    }

    fn string(&mut self, value: &str) {
        self.0.extend(value.encode_utf16().chain([0]));
    }

    fn item(&mut self, style: u32, rect: [i16; 4], id: u16, class: u16, text: &str) {
        self.align();
        self.dword(style);
        self.dword(0);
        self.0.extend(rect.map(|n| n as u16));
        self.0.extend([id, u16::MAX, class]);
        self.string(text);
        self.0.push(0);
    }
}

#[cfg(test)]
mod tests;
