use ai_win_driver_kit::DriverTarget;
use std::{
    sync::mpsc::{self, Receiver, Sender},
    thread::{self, JoinHandle},
    time::Duration,
};
use windows::{
    Win32::{
        Foundation::{COLORREF, HWND},
        UI::{
            Input::KeyboardAndMouse::{GetFocus, SetFocus},
            WindowsAndMessaging::*,
        },
    },
    core::{PCWSTR, w},
};

const FIXTURE_TITLE: PCWSTR = w!("Atd driver permission fixture");

enum Action {
    Focus {
        protected: bool,
        reply: Sender<bool>,
    },
    ShowProtected(Sender<bool>),
    Destroy,
}

pub struct Fixture {
    pub target: DriverTarget,
    tx: Sender<Action>,
    worker: Option<JoinHandle<()>>,
}

impl Fixture {
    pub fn start() -> Self {
        let (ready, target) = mpsc::sync_channel(0);
        let (tx, requests) = mpsc::channel();
        let worker = thread::spawn(move || run(ready, requests));
        let target = target.recv_timeout(Duration::from_secs(5)).unwrap();
        Self {
            target,
            tx,
            worker: Some(worker),
        }
    }

    pub fn focus_password(&self) {
        self.focus(true);
    }

    pub fn focus_ordinary_edit(&self) {
        self.focus(false);
    }

    fn focus(&self, protected: bool) {
        let (tx, rx) = mpsc::channel();
        self.tx
            .send(Action::Focus {
                protected,
                reply: tx,
            })
            .unwrap();
        assert!(
            rx.recv_timeout(Duration::from_secs(3)).unwrap(),
            "activate the fixture window before a foreground input case"
        );
    }

    pub fn show_password(&self) {
        let (tx, rx) = mpsc::channel();
        self.tx.send(Action::ShowProtected(tx)).unwrap();
        assert!(rx.recv_timeout(Duration::from_secs(3)).unwrap());
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = self.tx.send(Action::Destroy);
        if let Some(worker) = self.worker.take() {
            worker.join().unwrap();
        }
    }
}

fn run(ready: mpsc::SyncSender<DriverTarget>, requests: Receiver<Action>) {
    // SAFETY: Ordinary controls are created only in this test-owned HWND. All native operations
    // run on the creating thread, and no input is dispatched to any other window.
    unsafe {
        let window = CreateWindowExW(
            WS_EX_LAYERED,
            w!("STATIC"),
            FIXTURE_TITLE,
            WS_VISIBLE | WS_OVERLAPPEDWINDOW,
            220,
            160,
            460,
            180,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        SetLayeredWindowAttributes(window, COLORREF(0), 255, LWA_ALPHA).unwrap();
        let edit = control(
            window,
            w!("EDIT"),
            w!("Atd ordinary fixture text"),
            WS_VISIBLE,
            12,
        );
        let password = control(
            window,
            w!("EDIT"),
            w!("Atd fixture sentinel"),
            WINDOW_STYLE(ES_PASSWORD as u32),
            50,
        );
        ready
            .send(DriverTarget {
                pid: std::process::id(),
                window_id: window.0.addr() as i64,
            })
            .unwrap();

        'messages: loop {
            let mut msg = MSG::default();
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            match requests.recv_timeout(Duration::from_millis(10)) {
                Ok(Action::Focus { protected, reply }) => {
                    let control = if protected { password } else { edit };
                    let _ = SetForegroundWindow(window);
                    let _ = SetFocus(Some(control));
                    let _ = reply.send(GetForegroundWindow() == window && GetFocus() == control);
                }
                Ok(Action::ShowProtected(reply)) => {
                    let _ = ShowWindow(password, SW_SHOW);
                    let _ = reply.send(IsWindowVisible(password).as_bool());
                }
                Ok(Action::Destroy) | Err(mpsc::RecvTimeoutError::Disconnected) => break 'messages,
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
        }
        let _ = DestroyWindow(edit);
        let _ = DestroyWindow(password);
        let _ = DestroyWindow(window);
    }
}

unsafe fn control(window: HWND, class: PCWSTR, title: PCWSTR, style: WINDOW_STYLE, y: i32) -> HWND {
    // SAFETY: The caller owns the parent window and all string pointers are static.
    unsafe {
        CreateWindowExW(
            WS_EX_CLIENTEDGE,
            class,
            title,
            WS_CHILD | WS_TABSTOP | style,
            12,
            y,
            360,
            30,
            Some(window),
            None,
            None,
            None,
        )
        .unwrap()
    }
}
