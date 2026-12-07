use std::sync::mpsc;
use windows::{
    Win32::{
        Foundation::{HINSTANCE, HWND},
        UI::{
            Input::KeyboardAndMouse::{GetFocus, SetFocus},
            WindowsAndMessaging::*,
        },
    },
    core::w,
};

#[derive(Clone, Copy)]
pub(super) enum Control {
    Ordinary = 101,
    Protected = 102,
}

pub(super) enum Action {
    Focus(Control),
    Repaint(bool),
}

pub(super) struct Request {
    pub action: Action,
    pub reply: mpsc::SyncSender<bool>,
}

impl Request {
    pub fn run(self, owner: HWND) {
        // SAFETY: Only the fixture STA calls this, with its own root HWND and owned child controls.
        let passed = unsafe {
            match self.action {
                Action::Focus(control) => {
                    let target = GetDlgItem(Some(owner), control as i32).unwrap();
                    if GetForegroundWindow() != owner {
                        let _ = SetForegroundWindow(owner);
                    }
                    let _ = SetFocus(Some(target));
                    GetForegroundWindow() == owner && GetFocus() == target
                }
                Action::Repaint(alternate) => {
                    let ordinary = GetDlgItem(Some(owner), Control::Ordinary as i32).unwrap();
                    let text = if alternate {
                        w!("Sample A")
                    } else {
                        w!("Sample B")
                    };
                    SetWindowTextW(ordinary, text).is_ok()
                }
            }
        };
        let _ = self.reply.send(passed);
    }
}

pub(super) fn add(owner: HWND, instance: HINSTANCE) {
    // SAFETY: The fixture STA creates both child controls under its own test root.
    unsafe {
        for (control, x, style) in [
            (Control::Ordinary, 16, WINDOW_STYLE(0)),
            (Control::Protected, 140, WINDOW_STYLE(ES_PASSWORD as u32)),
        ] {
            CreateWindowExW(
                WINDOW_EX_STYLE(0),
                w!("EDIT"),
                w!(""),
                WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | style,
                x,
                56,
                112,
                26,
                Some(owner),
                Some(HMENU(control as usize as *mut _)),
                Some(instance),
                None,
            )
            .unwrap();
        }
    }
}
