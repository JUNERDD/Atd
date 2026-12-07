use crate::win32::native_window::{
    NativeWindow, Spec, clear_userdata, store_create_param, userdata,
};
use std::{
    cell::{Cell, RefCell},
    collections::VecDeque,
    ffi::c_void,
    rc::Rc,
    sync::Arc,
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, WPARAM},
        UI::{
            Shell::{NIN_SELECT, NINF_KEY},
            WindowsAndMessaging::*,
        },
    },
    core::{PCWSTR, w},
};

pub(super) const CALLBACK: u32 = WM_APP + 10;
const CLASS: PCWSTR = w!("Atd.Tray");
const MAX_PENDING: usize = 64;
const NIN_KEYSELECT: u32 = NIN_SELECT | NINF_KEY;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Event {
    Select(u16),
    Context(u16),
}

struct Inbox {
    events: RefCell<VecDeque<Event>>,
    last: Cell<Option<(Event, u32, Instant)>>,
    rebuild: Cell<bool>,
    theme_changed: Cell<bool>,
    taskbar_created: u32,
    wake: Arc<dyn Fn() + Send + Sync>,
}

pub(super) struct Receiver {
    // Declared before `inbox` so DestroyWindow runs WM_NCDESTROY before `inbox` drops.
    window: NativeWindow,
    inbox: Rc<Inbox>,
}

impl Receiver {
    pub(super) fn create(wake: Arc<dyn Fn() + Send + Sync>) -> Result<Self, String> {
        // SAFETY: RegisterWindowMessageW takes a static NUL-terminated message name.
        let taskbar_created = unsafe { RegisterWindowMessageW(w!("TaskbarCreated")) };
        if taskbar_created == 0 {
            return Err("Explorer restart notifications are unavailable.".into());
        }
        let inbox = Rc::new(Inbox {
            events: RefCell::default(),
            last: Cell::default(),
            rebuild: Cell::new(false),
            theme_changed: Cell::new(false),
            taskbar_created,
            wake,
        });
        // SAFETY: `window` is declared before `inbox`, so WM_NCDESTROY clears GWLP_USERDATA
        // while `inbox` is still live.
        let window = unsafe {
            NativeWindow::create(Spec {
                class: CLASS,
                class_style: WNDCLASS_STYLES::default(),
                procedure: Some(procedure),
                cursor: false,
                black_background: false,
                extended: WS_EX_TOOLWINDOW,
                style: WS_POPUP,
                title: "",
                x: 0,
                y: 0,
                width: 0,
                height: 0,
                parent: None,
                param: Some(Rc::as_ptr(&inbox).cast::<c_void>()),
                exclude_from_capture: false,
            })?
        };
        Ok(Self { window, inbox })
    }

    pub(super) fn hwnd(&self) -> HWND {
        self.window.hwnd()
    }

    pub(super) fn take_events(&self) -> (bool, bool, VecDeque<Event>) {
        (
            self.inbox.rebuild.replace(false),
            self.inbox.theme_changed.replace(false),
            self.inbox.events.take(),
        )
    }
}

unsafe extern "system" fn procedure(hwnd: HWND, message: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if message == WM_NCCREATE {
        // SAFETY: Windows supplies CREATESTRUCTW during this call. The receiver owns the Inbox.
        unsafe { store_create_param(hwnd, lp) };
        return LRESULT(1);
    }
    if message == WM_NCDESTROY {
        clear_userdata(hwnd);
        // SAFETY: Forward WM_NCDESTROY after detaching GWLP_USERDATA.
        return unsafe { DefWindowProcW(hwnd, message, wp, lp) };
    }
    // SAFETY: GWLP_USERDATA holds the stable, STA-only Inbox until WM_NCDESTROY clears it above.
    let inbox = unsafe { userdata::<Inbox>(hwnd) };
    if let Some(inbox) = inbox {
        if message == inbox.taskbar_created || message == WM_DPICHANGED {
            inbox.rebuild.set(true);
            (inbox.wake)();
            return LRESULT(0);
        }
        if matches!(
            message,
            WM_SETTINGCHANGE | WM_THEMECHANGED | WM_SYSCOLORCHANGE
        ) {
            inbox.theme_changed.set(true);
            (inbox.wake)();
        }
        if message == CALLBACK {
            let code = lp.0 as u32 & 0xffff;
            let id = (lp.0 as u32 >> 16) as u16;
            let event = match code {
                NIN_SELECT | NIN_KEYSELECT | WM_LBUTTONUP => Some(Event::Select(id)),
                WM_CONTEXTMENU | WM_RBUTTONUP => Some(Event::Context(id)),
                _ => None,
            };
            if let Some(event) = event {
                let now = Instant::now();
                let alternate = inbox.last.get().is_some_and(|(previous, source, at)| {
                    previous == event
                        && source != code
                        && now.duration_since(at) < Duration::from_millis(150)
                });
                if !alternate {
                    inbox.last.set(Some((event, code, now)));
                    let mut events = inbox.events.borrow_mut();
                    if events.len() < MAX_PENDING {
                        events.push_back(event);
                        (inbox.wake)();
                    }
                }
            }
            return LRESULT(0);
        }
    }
    // SAFETY: Forward unhandled messages to Win32.
    unsafe { DefWindowProcW(hwnd, message, wp, lp) }
}
