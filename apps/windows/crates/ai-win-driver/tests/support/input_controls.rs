use std::{cell::Cell, sync::mpsc::Sender};
use windows::{
    Win32::{
        Foundation::{HWND, WPARAM},
        UI::{
            Input::KeyboardAndMouse::{GetFocus, SetFocus},
            WindowsAndMessaging::*,
        },
    },
    core::{PCWSTR, w},
};

const FIRST: usize = 101;
const SECOND: usize = 102;
const STATUS: usize = 200;

thread_local! {
    static BUTTON_CLICKS: Cell<[u32; 2]> = const { Cell::new([0, 0]) };
}

#[derive(Debug)]
pub(super) enum Command {
    Initialize(Sender<()>),
    FocusOther(Sender<bool>),
    Reposition {
        move_original: bool,
        reply: Sender<()>,
    },
    Clicks(Sender<[u32; 2]>),
    OtherText(Sender<String>),
    ShowPrevious {
        worker: u32,
        reply: Sender<usize>,
    },
    PreviousForeground(Sender<bool>),
    ArmClickRefusal {
        after_first: bool,
        reply: Sender<()>,
    },
}

#[derive(Default)]
pub(super) struct Controls {
    inputs: Option<Inputs>,
    previous: Option<HWND>,
}

struct Inputs {
    other: HWND,
    first: HWND,
    second: HWND,
}

impl Controls {
    pub(super) fn command(&mut self, parent: HWND, command: Command) {
        match command {
            Command::Initialize(reply) => {
                let other = create(parent, w!("EDIT"), w!("second ordinary edit"), 91, 12, 48);
                super::uia_password::install_if_armed(other);
                self.inputs = Some(Inputs {
                    other,
                    first: create(
                        parent,
                        w!("BUTTON"),
                        w!("First fixture button"),
                        FIRST,
                        12,
                        84,
                    ),
                    second: create(
                        parent,
                        w!("BUTTON"),
                        w!("Second fixture button"),
                        SECOND,
                        184,
                        84,
                    ),
                });
                create(
                    parent,
                    w!("STATIC"),
                    w!("Ready for submission"),
                    STATUS,
                    12,
                    112,
                );
                reply.send(()).unwrap();
            }
            Command::FocusOther(reply) => {
                let other = self.inputs.as_ref().unwrap().other;
                // SAFETY: The focus target is an ordinary control in the test-owned foreground window.
                unsafe {
                    let _ = SetFocus(Some(other));
                    reply
                        .send(GetFocus() == other && GetForegroundWindow() == parent)
                        .unwrap();
                }
            }
            Command::Reposition {
                move_original,
                reply,
            } => {
                let inputs = self.inputs.as_ref().unwrap();
                // SAFETY: Move only test-owned buttons in their shared parent. No user input or
                // system activation carries out either layout change.
                unsafe {
                    if move_original {
                        SetWindowPos(
                            inputs.first,
                            None,
                            184,
                            84,
                            0,
                            0,
                            SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER,
                        )
                        .unwrap();
                    }
                    SetWindowPos(
                        inputs.second,
                        Some(HWND_TOP),
                        12,
                        84,
                        0,
                        0,
                        SWP_NOSIZE | SWP_NOACTIVATE,
                    )
                    .unwrap();
                }
                reply.send(()).unwrap();
            }
            Command::Clicks(reply) => {
                reply.send(BUTTON_CLICKS.get()).unwrap();
            }
            Command::ShowPrevious { worker, reply } => {
                // SAFETY: The fixture creates its own second ordinary window. It grants
                // foreground permission only to its verified, fixture-owned child process.
                unsafe {
                    let previous = CreateWindowExW(
                        WINDOW_EX_STYLE(0),
                        w!("STATIC"),
                        w!("Atd original foreground fixture"),
                        WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                        675,
                        155,
                        440,
                        180,
                        None,
                        None,
                        None,
                        None,
                    )
                    .unwrap();
                    let field = create(
                        previous,
                        w!("EDIT"),
                        w!("original window fixture"),
                        701,
                        12,
                        12,
                    );
                    let _ = SetForegroundWindow(previous);
                    let _ = SetFocus(Some(field));
                    assert_eq!(GetForegroundWindow(), previous);
                    AllowSetForegroundWindow(worker).unwrap();
                    self.previous = Some(previous);
                    reply.send(previous.0.addr()).unwrap();
                }
            }
            Command::PreviousForeground(reply) => {
                // SAFETY: Foreground state is observed in the fixture's desktop, without sending input.
                let current = unsafe { GetForegroundWindow() };
                reply.send(self.previous == Some(current)).unwrap();
            }
            Command::ArmClickRefusal { after_first, reply } => {
                super::button_edge::arm(parent, self.inputs.as_ref().unwrap().first, after_first);
                reply.send(()).unwrap();
            }
            Command::OtherText(reply) => {
                let mut text = [0; 100];
                // SAFETY: Read only our ordinary fixture edit control. The buffer is initialized.
                let length =
                    unsafe { GetWindowTextW(self.inputs.as_ref().unwrap().other, &mut text) };
                reply
                    .send(String::from_utf16_lossy(&text[..length.max(0) as usize]))
                    .unwrap();
            }
        }
    }
}

impl Drop for Controls {
    fn drop(&mut self) {
        if let Some(previous) = self.previous {
            // SAFETY: The secondary HWND is owned by this thread and its fixture.
            let _ = unsafe { DestroyWindow(previous) };
        }
    }
}

pub(super) fn on_command(window: HWND, w: WPARAM) {
    if w.0 >> 16 != BN_CLICKED as usize {
        return;
    }
    if let id @ (FIRST | SECOND) = w.0 & 0xffff {
        let mut clicks = BUTTON_CLICKS.get();
        clicks[id - FIRST] += 1;
        BUTTON_CLICKS.set(clicks);
        if id == FIRST {
            // SAFETY: The child lookup and text update affect only the test-owned result label.
            unsafe {
                if let Ok(status) = GetDlgItem(Some(window), STATUS as i32) {
                    let _ = SetWindowTextW(status, w!("Order accepted"));
                }
            }
        }
    }
}

fn create(parent: HWND, kind: PCWSTR, label: PCWSTR, id: usize, x: i32, y: i32) -> HWND {
    // SAFETY: The parent belongs to this fixture thread, pointers are static and hMenu is
    // interpreted as a child control ID with WS_CHILD.
    unsafe {
        CreateWindowExW(
            WINDOW_EX_STYLE(0),
            kind,
            label,
            WS_CHILD | WS_VISIBLE | WS_TABSTOP,
            x,
            y,
            148,
            28,
            Some(parent),
            Some(HMENU(std::ptr::without_provenance_mut(id))),
            None,
            None,
        )
        .unwrap()
    }
}
