use std::{cell::Cell, time::Instant};
use windows::Win32::{
    Foundation::{HWND, POINT, RECT},
    UI::{
        Input::{
            GetCurrentInputMessageSource, IMO_HARDWARE, INPUT_MESSAGE_SOURCE,
            KeyboardAndMouse::{GetAsyncKeyState, VK_ESCAPE, VK_LBUTTON},
        },
        WindowsAndMessaging::*,
    },
};

thread_local! {
    static PRESS: Cell<Option<(HWND, Instant)>> = const { Cell::new(None) };
}

pub fn record_press(hwnd: HWND) {
    let mut source = INPUT_MESSAGE_SOURCE::default();
    // SAFETY: Called during native message handling and the output has the correct ABI.
    let hard = unsafe { GetCurrentInputMessageSource(&mut source) }.is_ok()
        && source.originId == IMO_HARDWARE;
    PRESS.with(|recent| recent.set(hard.then(|| (hwnd, Instant::now()))));
}

pub fn claim_press(hwnd: HWND) -> bool {
    left_down()
        && PRESS.with(|last| {
            last.take().is_some_and(|(pressed, when)| {
                hwnd == pressed && when.elapsed().as_secs_f64() <= 2.0
            })
        })
}

pub fn cursor() -> Option<POINT> {
    let mut point = POINT::default();
    // SAFETY: Windows writes to an initialized cursor point.
    unsafe { GetCursorPos(&mut point) }.is_ok().then_some(point)
}

pub fn left_down() -> bool {
    // SAFETY: Querying the asynchronous state does not synthesize input.
    unsafe { GetAsyncKeyState(i32::from(VK_LBUTTON.0)) < 0 }
}

pub fn escaped() -> bool {
    // SAFETY: Querying the asynchronous state does not synthesize input.
    unsafe { GetAsyncKeyState(i32::from(VK_ESCAPE.0)) < 0 }
}

pub fn desktop_at(point: POINT) -> bool {
    // SAFETY: Window queries return non-owning references and write to bounded buffers.
    unsafe {
        let hwnd = GetAncestor(WindowFromPoint(point), GA_ROOT);
        let shell = GetShellWindow();
        if hwnd.is_invalid() || shell.is_invalid() {
            return false;
        }
        if hwnd == shell {
            return true;
        }
        let mut process = 0;
        let mut shell_process = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut process));
        GetWindowThreadProcessId(shell, Some(&mut shell_process));
        let mut class = [0; 32];
        let len = GetClassNameW(hwnd, &mut class) as usize;
        let name = String::from_utf16_lossy(&class[..len]);
        (process != 0 && process == shell_process && matches!(name.as_str(), "WorkerW" | "Progman"))
            || name == "Atd.DesktopPin"
                && process == windows::Win32::System::Threading::GetCurrentProcessId()
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Drag {
    pub original: RECT,
    pub start: POINT,
    edges: (i32, i32),
}

impl Drag {
    pub fn new(original: RECT, start: POINT) -> Self {
        let edge = |point: i32, near: i32, far: i32| {
            if point.saturating_sub(near) < 14 {
                -1
            } else if far.saturating_sub(point) < 14 {
                1
            } else {
                0
            }
        };
        let x = edge(start.x, original.left, original.right);
        let y = edge(start.y, original.top, original.bottom);
        Self {
            original,
            start,
            edges: if x != 0 && y != 0 { (x, y) } else { (0, 0) },
        }
    }

    pub fn changed(&self, point: POINT) -> bool {
        point
            .x
            .abs_diff(self.start.x)
            .max(point.y.abs_diff(self.start.y))
            > 5
    }

    pub fn bounds(&self, point: POINT) -> RECT {
        let dx = point.x.saturating_sub(self.start.x);
        let dy = point.y.saturating_sub(self.start.y);
        let mut bounds = self.original;
        if self.edges == (0, 0) {
            bounds.left += dx;
            bounds.right += dx;
            bounds.top += dy;
            bounds.bottom += dy;
        } else {
            match self.edges.0 {
                -1 => {
                    bounds.left = (bounds.left + dx).clamp(bounds.right - 4096, bounds.right - 112)
                }
                1 => {
                    bounds.right = (bounds.right + dx).clamp(bounds.left + 112, bounds.left + 4096)
                }
                _ => {}
            }
            match self.edges.1 {
                -1 => {
                    bounds.top = (bounds.top + dy).clamp(bounds.bottom - 4096, bounds.bottom - 112)
                }
                1 => {
                    bounds.bottom = (bounds.bottom + dy).clamp(bounds.top + 112, bounds.top + 4096)
                }
                _ => {}
            }
        }
        bounds
    }
}
