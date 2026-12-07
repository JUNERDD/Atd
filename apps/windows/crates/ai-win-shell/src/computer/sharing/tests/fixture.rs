use super::{controls, *};
use std::{
    sync::{
        Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
};
use windows::{
    Graphics::Capture::GraphicsCaptureSession,
    Win32::{
        Foundation::*,
        Graphics::Gdi::{COLOR_WINDOW, GetSysColorBrush},
        System::{
            LibraryLoader::GetModuleHandleW,
            WinRT::{RO_INIT_SINGLETHREADED, RoInitialize, RoUninitialize},
        },
        UI::{Input::KeyboardAndMouse::SetFocus, WindowsAndMessaging::*},
    },
    core::{HSTRING, w},
};

pub(super) struct Fixture {
    pub(super) sharing: Sharing,
    pub(super) devices: DeviceArbiter,
    pub(super) names: Vec<String>,
    expected: Arc<Mutex<Option<Choice>>>,
    cancelled: Arc<AtomicBool>,
    quit: Arc<AtomicBool>,
    pub(super) close: mpsc::Sender<usize>,
    controls: mpsc::Sender<controls::Request>,
    ui: Option<JoinHandle<()>>,
    _apartment: Apartment,
}

impl Fixture {
    pub(super) fn new() -> Self {
        let apartment = Apartment::new();
        assert!(
            desktop::interactive(),
            "Windows must be unlocked and interactive"
        );
        assert!(GraphicsCaptureSession::IsSupported().unwrap());
        let unique = id();
        let names = (1..=4)
            .map(|i| format!("Atd WGC sample {i} {unique}"))
            .collect::<Vec<_>>();
        let devices = DeviceArbiter::default();
        let (sender, receiver) = mpsc::sync_channel(1);
        let (close, closing) = mpsc::channel::<usize>();
        let (controls, commands) = mpsc::channel::<controls::Request>();
        let expected = Arc::new(Mutex::new(None));
        let cancelled = Arc::new(AtomicBool::new(false));
        let quit = Arc::new(AtomicBool::new(false));
        let ui = {
            let (names, expected, cancelled, quit) = (
                names.clone(),
                expected.clone(),
                cancelled.clone(),
                quit.clone(),
            );
            thread::spawn(move || {
                let _apartment = Apartment::new();
                let mut windows: Vec<_> = names
                    .iter()
                    .enumerate()
                    .map(|(i, n)| Some(window(i, n)))
                    .collect();
                let owner = window(4, "Atd WGC picker fixture");
                while !quit.load(Ordering::Acquire) {
                    if let Ok(index) = closing.try_recv() {
                        drop(windows[index].take());
                    }
                    if let Ok(command) = commands.try_recv() {
                        command.run(windows[0].as_ref().unwrap().0);
                    }
                    match receiver.try_recv() {
                        Ok(selection) => {
                            let choice = expected
                                .lock()
                                .unwrap()
                                .take()
                                .expect("unexpected picker request");
                            choose(owner.0, selection, choice, &cancelled, &quit);
                        }
                        Err(mpsc::TryRecvError::Empty) => pump(),
                        Err(mpsc::TryRecvError::Disconnected) => break,
                    }
                }
            })
        };
        Self {
            sharing: Sharing::new(devices.clone(), sender, Arc::new(|| {})),
            devices,
            names,
            expected,
            cancelled,
            quit,
            close,
            controls,
            ui: Some(ui),
            _apartment: apartment,
        }
    }

    pub(super) fn expect_selection(&self, index: usize) {
        eprintln!(
            "In the system picker, select only the window '{}'.",
            self.names[index]
        );
        self.choose_next(Choice::Window(self.names[index].clone()));
    }

    pub(super) fn cancel_selection(&self) {
        eprintln!("The system picker will open and be cancelled by the fixture.");
        self.choose_next(Choice::CancelByCaller);
    }

    pub(super) fn dismiss_selection(&self) {
        eprintln!("Dismiss the system picker with Cancel. Do not choose a window.");
        self.choose_next(Choice::DismissDialog);
    }

    fn choose_next(&self, choice: Choice) {
        *self.expected.lock().unwrap() = Some(choice);
        self.cancelled.store(false, Ordering::Release);
    }

    pub(super) fn stop(&self) -> impl Fn() -> bool + use<> {
        let deadline = Instant::now() + Duration::from_secs(45);
        let signal = self.cancelled.clone();
        move || signal.load(Ordering::Acquire) || Instant::now() >= deadline
    }

    pub(super) fn control(&self, action: controls::Action) {
        let (reply, result) = mpsc::sync_channel(1);
        self.controls
            .send(controls::Request { action, reply })
            .unwrap();
        assert!(
            result.recv_timeout(Duration::from_secs(3)).unwrap(),
            "fixture control update failed; keep the test desktop active"
        );
    }

    pub(super) fn assert_empty(&mut self) {
        assert!(self.sharing.previews().is_empty());
        assert!(
            self.sharing.monitor().is_empty(),
            "stopped capture retained pixels"
        );
        assert!(self.devices.held().is_empty());
        assert!(self.devices.claim(&[DeviceResource::Dialog]).is_ok());
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.sharing.clear();
        self.quit.store(true, Ordering::Release);
        let result = self.ui.take().unwrap().join();
        if !thread::panicking() {
            result.expect("system picker fixture UI");
        }
    }
}

enum Choice {
    Window(String),
    CancelByCaller,
    DismissDialog,
}

fn choose(
    owner: HWND,
    selection: picker::Selection,
    choice: Choice,
    cancelled: &AtomicBool,
    quit: &AtomicBool,
) {
    let (tx, rx) = mpsc::sync_channel(1);
    let picker = picker::Picker::start(
        owner,
        picker::Selection {
            cancelled: selection.cancelled.clone(),
            reply: tx,
        },
    )
    .expect("system picker started from the fixture HWND");
    if matches!(choice, Choice::CancelByCaller) {
        cancelled.store(true, Ordering::Release);
    }
    let limit = Instant::now() + Duration::from_secs(48);
    while !picker.tick() && !quit.load(Ordering::Acquire) {
        assert!(Instant::now() < limit, "system picker failed to settle");
        pump();
    }
    let item = rx.try_recv().ok().flatten();
    let item = match choice {
        Choice::Window(name) => {
            let item = item.expect("choose the specified fixture window");
            assert!(
                item.DisplayName()
                    .is_ok_and(|actual| actual == name.as_str())
            );
            Some(item)
        }
        Choice::CancelByCaller => {
            assert!(selection.cancelled.load(Ordering::Acquire));
            assert!(item.is_none());
            None
        }
        Choice::DismissDialog => {
            assert!(
                !selection.cancelled.load(Ordering::Acquire),
                "the picker timed out"
            );
            assert!(
                item.is_none(),
                "dismiss the picker without selecting a source"
            );
            None
        }
    };
    drop(picker);
    let _ = selection.reply.send(item);
}

struct Apartment;

impl Apartment {
    fn new() -> Self {
        // SAFETY: the test and picker threads initialize and uninitialize their own WinRT STA.
        unsafe { RoInitialize(RO_INIT_SINGLETHREADED) }.unwrap();
        Self
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: every Apartment represents a successful initialization on the current thread.
        unsafe { RoUninitialize() };
    }
}

struct Window(HWND);

impl Drop for Window {
    fn drop(&mut self) {
        // SAFETY: the test owns this fixture HWND and is running on its UI thread.
        let _ = unsafe { DestroyWindow(self.0) };
    }
}

fn window(index: usize, title: &str) -> Window {
    static CLASS: OnceLock<()> = OnceLock::new();
    // SAFETY: the class uses a system brush and DefWindowProcW; both windows live on this STA.
    unsafe {
        let class = w!("AtdGraphicsCaptureTest");
        let instance = GetModuleHandleW(None).unwrap().into();
        CLASS.get_or_init(|| {
            let descriptor = WNDCLASSW {
                lpfnWndProc: Some(window_proc),
                hInstance: instance,
                lpszClassName: class,
                hbrBackground: GetSysColorBrush(COLOR_WINDOW),
                ..Default::default()
            };
            assert_ne!(RegisterClassW(&descriptor), 0);
        });
        let hwnd = Window(
            CreateWindowExW(
                WS_EX_APPWINDOW,
                class,
                &HSTRING::from(title),
                WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                24 + (index % 2) as i32 * 312,
                24 + (index / 2) as i32 * 196,
                300,
                180,
                None,
                None,
                Some(instance),
                None,
            )
            .unwrap(),
        );
        let button = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            w!("BUTTON"),
            w!("Atd sample control"),
            WS_CHILD | WS_VISIBLE | WS_TABSTOP,
            16,
            16,
            150,
            32,
            Some(hwnd.0),
            None,
            Some(instance),
            None,
        )
        .unwrap();
        if index == 0 {
            controls::add(hwnd.0, instance);
        }
        if index == 4 {
            let _ = SetFocus(Some(button));
        }
        hwnd
    }
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    // SAFETY: forward the message and its parameters as received from Windows.
    unsafe { DefWindowProcW(hwnd, message, wparam, lparam) }
}

fn pump() {
    // SAFETY: message dispatch is confined to test windows on their owning thread.
    unsafe {
        let mut msg = MSG::default();
        while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
    thread::sleep(Duration::from_millis(10));
}
