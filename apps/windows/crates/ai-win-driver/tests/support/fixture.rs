use super::input_controls::{self, Command};
use super::process::WINDOW_PROPERTY;
use ai_win_driver_kit::DriverTarget;
use std::{
    sync::{
        Mutex,
        mpsc::{self, Receiver, Sender},
    },
    thread::{self, JoinHandle},
    time::Duration,
};
use windows::{
    Win32::{
        Foundation::{COLORREF, HANDLE, HWND, LPARAM, LRESULT, WPARAM},
        UI::{
            Input::KeyboardAndMouse::{GetFocus, SetFocus},
            WindowsAndMessaging::*,
        },
    },
    core::{HSTRING, PCWSTR, w},
};

static PROVIDER_GATE: Mutex<Option<ProviderGate>> = Mutex::new(None);

struct ProviderGate {
    blocked: Sender<()>,
    release: Receiver<()>,
}

const FIXTURE_TITLE: PCWSTR = w!("Atd driver permission fixture");

enum Action {
    Focus {
        protected: bool,
        reply: Sender<bool>,
    },
    ShowProtected(Sender<bool>),
    AddSnapshotLabel(Sender<()>),
    RemoveMarker(Sender<bool>),
    ProtectOrdinaryAncestor(Sender<bool>),
    ReadOrdinary(Sender<String>),
    Input(Command),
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

    pub fn initialize_inputs(&self) {
        self.input(Command::Initialize)
    }

    pub fn focus_other_edit(&self) {
        assert!(self.input(Command::FocusOther));
    }

    pub fn arm_click_refusal(&self, after_first: bool) {
        self.input(|reply| Command::ArmClickRefusal { after_first, reply });
    }

    pub fn reposition_buttons(&self, move_original: bool) {
        self.input(|reply| Command::Reposition {
            move_original,
            reply,
        });
    }

    pub fn show_previous_for(&self, worker: u32) -> usize {
        self.input(|reply| Command::ShowPrevious { worker, reply })
    }

    pub fn previous_is_foreground(&self) -> bool {
        self.input(Command::PreviousForeground)
    }

    pub fn button_clicks(&self) -> [u32; 2] {
        self.input(Command::Clicks)
    }

    pub fn other_text(&self) -> String {
        self.input(Command::OtherText)
    }

    fn input<T>(&self, build: impl FnOnce(Sender<T>) -> Command) -> T {
        let (tx, rx) = mpsc::channel();
        self.tx.send(Action::Input(build(tx))).unwrap();
        rx.recv_timeout(Duration::from_secs(3)).unwrap()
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

    pub fn pause_provider(&self) -> (Receiver<()>, Sender<()>) {
        let (blocked, entered) = mpsc::channel();
        let (release, resume) = mpsc::channel();
        let mut gate = PROVIDER_GATE.lock().unwrap();
        assert!(gate.is_none());
        *gate = Some(ProviderGate {
            blocked,
            release: resume,
        });
        (entered, release)
    }

    pub fn remove_marker(&self) {
        let (tx, rx) = mpsc::channel();
        self.tx.send(Action::RemoveMarker(tx)).unwrap();
        assert!(rx.recv_timeout(Duration::from_secs(3)).unwrap());
    }

    pub fn ordinary_text(&self) -> String {
        let (tx, rx) = mpsc::channel();
        self.tx.send(Action::ReadOrdinary(tx)).unwrap();
        rx.recv_timeout(Duration::from_secs(3)).unwrap()
    }

    pub fn protect_ordinary_ancestor(&self) {
        let (tx, rx) = mpsc::channel();
        self.tx.send(Action::ProtectOrdinaryAncestor(tx)).unwrap();
        assert!(rx.recv_timeout(Duration::from_secs(3)).unwrap());
    }

    pub fn add_snapshot_label(&self) {
        let (tx, rx) = mpsc::channel();
        self.tx.send(Action::AddSnapshotLabel(tx)).unwrap();
        rx.recv_timeout(Duration::from_secs(3)).unwrap();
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
        SetPropW(
            window,
            &HSTRING::from(WINDOW_PROPERTY),
            Some(HANDLE(std::ptr::without_provenance_mut(1))),
        )
        .unwrap();
        let original = GetWindowLongPtrW(window, GWLP_WNDPROC);
        assert_ne!(original, 0);
        SetWindowLongPtrW(window, GWLP_USERDATA, original);
        assert_ne!(
            SetWindowLongPtrW(window, GWLP_WNDPROC, window_proc as *const () as isize),
            0
        );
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

        let mut inputs = input_controls::Controls::default();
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
                Ok(Action::AddSnapshotLabel(reply)) => {
                    control(
                        window,
                        w!("STATIC"),
                        w!("Atd stable snapshot label"),
                        WS_VISIBLE,
                        80,
                    );
                    let _ = reply.send(());
                }
                Ok(Action::ShowProtected(reply)) => {
                    let _ = ShowWindow(password, SW_SHOW);
                    let _ = reply.send(IsWindowVisible(password).as_bool());
                }
                Ok(Action::ProtectOrdinaryAncestor(reply)) => {
                    let _ = ShowWindow(password, SW_SHOW);
                    let _ = reply.send(
                        SetParent(edit, Some(password)).ok() == Some(window)
                            && GetAncestor(edit, GA_PARENT) == password,
                    );
                }
                Ok(Action::Input(command)) => inputs.command(window, command),
                Ok(Action::ReadOrdinary(reply)) => {
                    let mut buffer = [0u16; 128];
                    let length = GetWindowTextW(edit, &mut buffer).max(0);
                    let _ = reply.send(String::from_utf16_lossy(&buffer[..length as usize]));
                }
                Ok(Action::RemoveMarker(reply)) => {
                    let removed = RemovePropW(window, &HSTRING::from(WINDOW_PROPERTY));
                    let _ = reply.send(removed.is_ok());
                }
                Ok(Action::Destroy) | Err(mpsc::RecvTimeoutError::Disconnected) => break 'messages,
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
        }
        *PROVIDER_GATE.lock().unwrap() = None;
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

unsafe extern "system" fn window_proc(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    if message == WM_COMMAND {
        input_controls::on_command(window, w);
    }
    if message == WM_GETOBJECT
        && let Some(gate) = PROVIDER_GATE.lock().unwrap().take()
    {
        let _ = gate.blocked.send(());
        let _ = gate.release.recv_timeout(Duration::from_secs(4));
    }
    // SAFETY: The original class procedure is stored in GWLP_USERDATA before subclassing.
    // Delegate every message unmodified to that HWND's own window procedure.
    unsafe {
        let original = GetWindowLongPtrW(window, GWLP_USERDATA);
        let proc: WNDPROC = std::mem::transmute(original);
        CallWindowProcW(proc, window, message, w, l)
    }
}
