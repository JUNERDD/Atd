mod board;
mod paint;
pub(crate) mod pointer;

pub(crate) use board::{Live, PreviewStatus};

use super::sharing::desktop;
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Instant,
};
use windows::{
    Win32::{
        Foundation::*,
        Graphics::Gdi::*,
        System::{LibraryLoader::GetModuleHandleW, RemoteDesktop::*},
        UI::WindowsAndMessaging::*,
    },
    core::w,
};

struct State {
    board: Live,
    serial: Arc<AtomicU64>,
    hwnd: Cell<HWND>,
    shown: RefCell<String>,
    pointer: pointer::Pointer,
    painted: Cell<Option<(u64, u64, usize)>>,
}

pub(crate) struct Monitor(Rc<State>);

impl Monitor {
    pub fn new(board: Live, serial: Arc<AtomicU64>) -> Self {
        Self(Rc::new(State {
            board,
            serial,
            hwnd: Cell::new(HWND::default()),
            shown: RefCell::default(),
            pointer: pointer::Pointer::new(),
            painted: Cell::new(None),
        }))
    }

    pub fn show(&self, task: &str, active: bool) -> bool {
        if !self
            .0
            .board
            .lock()
            .is_ok_and(|b| b.task == task && !task.is_empty() && !b.sources.is_empty())
            || !desktop::interactive()
        {
            return false;
        }
        let Some(hwnd) = self.window() else {
            return false;
        };
        if let Ok(mut b) = self.0.board.lock() {
            if b.task != task || b.sources.is_empty() {
                return false;
            }
            b.visible = true;
        } else {
            return false;
        }
        self.0.shown.replace(task.into());
        // SAFETY: hwnd belongs to this STA and remains owned by Monitor.
        unsafe {
            let _ = ShowWindow(
                hwnd,
                if active {
                    SW_SHOWNORMAL
                } else {
                    SW_SHOWNOACTIVATE
                },
            );
            if active {
                let _ = SetForegroundWindow(hwnd);
            }
        }
        self.0.refresh();
        true
    }

    fn window(&self) -> Option<HWND> {
        let hwnd = self.0.hwnd.get();
        if !hwnd.is_invalid() {
            return Some(hwnd);
        }
        // SAFETY: the STA creates the window, and State remains alive through WM_NCDESTROY.
        unsafe {
            let class = w!("AtdComputerMonitorWindow");
            let instance = GetModuleHandleW(None).ok()?;
            let wc = WNDCLASSW {
                lpfnWndProc: Some(proc),
                hInstance: instance.into(),
                lpszClassName: class,
                hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
                ..Default::default()
            };
            RegisterClassW(&wc);
            let hwnd = CreateWindowExW(
                WS_EX_APPWINDOW,
                class,
                w!("Atd — Computer monitor"),
                WS_OVERLAPPEDWINDOW,
                CW_USEDEFAULT,
                CW_USEDEFAULT,
                960,
                640,
                None,
                None,
                Some(instance.into()),
                Some(Rc::as_ptr(&self.0).cast()),
            )
            .ok()?;
            self.0.hwnd.set(hwnd);
            if SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE).is_err()
                || WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION).is_err()
            {
                let _ = DestroyWindow(hwnd);
                return None;
            }
            Some(hwnd)
        }
    }

    pub fn update(&self) {
        let (task, terminal, mark) = self.0.board.lock().ok().map_or((None, false, None), |b| {
            let task = (!b.sources.is_empty()).then(|| b.task.clone());
            let mark = (b.visible && b.pointer && task.is_some())
                .then(|| b.mark.clone())
                .flatten();
            (task, b.has_terminal(), mark)
        });
        if let Some(task) = task {
            if !desktop::interactive() {
                self.0.suspend(PreviewStatus::Locked);
                return;
            }
            let changed = self.0.shown.borrow().as_str() != task;
            if changed && !self.show(&task, false) {
                self.0.suspend(PreviewStatus::Disconnected);
                return;
            }
            self.0.pointer.draw(mark.as_ref());
            self.0.refresh();
        } else {
            self.0.pointer.draw(None);
            if terminal {
                self.0.refresh();
            } else {
                self.0.hide();
            }
        }
    }
}

impl State {
    fn refresh(&self) {
        let serial = self.serial.load(Ordering::Acquire);
        let paint = self
            .board
            .lock()
            .ok()
            .map(|b| b.paint_key(serial, Instant::now()));
        if paint != self.painted.get() {
            self.painted.set(paint);
            repaint(self.hwnd.get());
        }
    }

    fn suspend(&self, status: PreviewStatus) {
        self.serial.fetch_add(1, Ordering::AcqRel);
        if let Ok(mut b) = self.board.lock() {
            b.suspend(status);
        }
        self.pointer.draw(None);
        self.refresh();
    }

    fn dismiss(&self) {
        if let Ok(mut b) = self.board.lock() {
            if !b.sources.is_empty() {
                self.serial.fetch_add(1, Ordering::AcqRel);
            }
            b.dismiss();
        }
        self.pointer.draw(None);
        self.hide();
    }

    fn hide(&self) {
        self.shown.borrow_mut().clear();
        self.painted.set(None);
        let hwnd = self.hwnd.get();
        if !hwnd.is_invalid() {
            // SAFETY: this is the STA-owned monitor HWND. Replace its client pixels before hiding.
            unsafe {
                if IsWindowVisible(hwnd).as_bool() {
                    repaint(hwnd);
                    let _ = ShowWindow(hwnd, SW_HIDE);
                }
            }
        }
    }
}

fn repaint(hwnd: HWND) {
    if !hwnd.is_invalid() {
        // SAFETY: the calling STA owns the window. RedrawWindow synchronously dispatches WM_PAINT.
        unsafe {
            let _ = RedrawWindow(
                Some(hwnd),
                None,
                None,
                RDW_INVALIDATE | RDW_NOERASE | RDW_UPDATENOW,
            );
        }
    }
}

impl Drop for Monitor {
    fn drop(&mut self) {
        self.0.dismiss();
        let hwnd = self.0.hwnd.get();
        if !hwnd.is_invalid() {
            // SAFETY: teardown on the same STA while State remains alive.
            unsafe {
                let _ = DestroyWindow(hwnd);
            }
        }
    }
}

unsafe extern "system" fn proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    // SAFETY: the pointer is installed from CreateWindowExW and cleared before State is dropped.
    unsafe {
        if msg == WM_NCCREATE {
            let cs = &*(l.0 as *const CREATESTRUCTW);
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, cs.lpCreateParams as isize);
        }
        let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const State;
        if let Some(s) = ptr.as_ref() {
            match msg {
                WM_CLOSE | WM_KEYDOWN if msg == WM_CLOSE || w.0 == 27 => {
                    s.dismiss();
                    return LRESULT(0);
                }
                WM_WTSSESSION_CHANGE => {
                    match w.0 as u32 {
                        WTS_SESSION_LOCK => s.suspend(PreviewStatus::Locked),
                        WTS_SESSION_LOGOFF | WTS_CONSOLE_DISCONNECT | WTS_REMOTE_DISCONNECT => {
                            s.suspend(PreviewStatus::Disconnected);
                        }
                        _ => {}
                    }
                    return LRESULT(0);
                }
                WM_PAINT => {
                    paint::draw(hwnd, &s.board, &s.serial);
                    return LRESULT(0);
                }
                WM_NCDESTROY => {
                    let _ = WTSUnRegisterSessionNotification(hwnd);
                    SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
                    s.hwnd.set(HWND::default());
                }
                _ => {}
            }
        }
        DefWindowProcW(hwnd, msg, w, l)
    }
}

#[cfg(test)]
mod window_tests;
