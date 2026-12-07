use std::{
    cell::{Cell, RefCell},
    collections::VecDeque,
    ffi::c_void,
    mem::size_of,
    rc::Rc,
    sync::Arc,
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM},
        System::LibraryLoader::GetModuleHandleW,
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
    taskbar_created: u32,
    wake: Arc<dyn Fn() + Send + Sync>,
}

pub(super) struct Receiver {
    hwnd: HWND,
    inbox: Rc<Inbox>,
    instance: HINSTANCE,
}

impl Receiver {
    pub(super) fn create(wake: Arc<dyn Fn() + Send + Sync>) -> Result<Self, String> {
        // SAFETY: The class proc is static and the hidden top-level HWND is used on the STA.
        unsafe {
            let instance = HINSTANCE(
                GetModuleHandleW(PCWSTR::null())
                    .map_err(|e| e.to_string())?
                    .0,
            );
            let taskbar_created = RegisterWindowMessageW(w!("TaskbarCreated"));
            if taskbar_created == 0 {
                return Err("Explorer restart notifications are unavailable.".into());
            }
            let class = WNDCLASSEXW {
                cbSize: size_of::<WNDCLASSEXW>() as u32,
                hInstance: instance,
                lpfnWndProc: Some(procedure),
                lpszClassName: CLASS,
                ..Default::default()
            };
            if RegisterClassExW(&class) == 0 {
                return Err("The notification area window could not be registered.".into());
            }
            let inbox = Rc::new(Inbox {
                events: RefCell::default(),
                last: Cell::default(),
                rebuild: Cell::new(false),
                taskbar_created,
                wake,
            });
            let hwnd = CreateWindowExW(
                WS_EX_TOOLWINDOW,
                CLASS,
                w!(""),
                WS_POPUP,
                0,
                0,
                0,
                0,
                None,
                None,
                Some(instance),
                Some(Rc::as_ptr(&inbox).cast::<c_void>()),
            );
            match hwnd {
                Ok(hwnd) => Ok(Self {
                    hwnd,
                    inbox,
                    instance,
                }),
                Err(error) => {
                    let _ = UnregisterClassW(CLASS, Some(instance));
                    Err(error.to_string())
                }
            }
        }
    }

    pub(super) fn hwnd(&self) -> HWND {
        self.hwnd
    }

    pub(super) fn take_events(&self) -> (bool, VecDeque<Event>) {
        (self.inbox.rebuild.replace(false), self.inbox.events.take())
    }
}

impl Drop for Receiver {
    fn drop(&mut self) {
        // SAFETY: Explicitly destroy the HWND while its borrowed Inbox and class are still live.
        unsafe {
            let _ = DestroyWindow(self.hwnd);
            let _ = UnregisterClassW(CLASS, Some(self.instance));
        }
    }
}

unsafe extern "system" fn procedure(hwnd: HWND, message: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if message == WM_NCCREATE {
        // SAFETY: Windows supplies CREATESTRUCTW during this call. The receiver owns the Inbox.
        unsafe {
            let create = &*(lp.0 as *const CREATESTRUCTW);
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, create.lpCreateParams as isize);
        }
        return LRESULT(1);
    }
    // SAFETY: GWLP_USERDATA holds the stable, STA-only Inbox until WM_NCDESTROY.
    let inbox = unsafe { (GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const Inbox).as_ref() };
    if let Some(inbox) = inbox {
        if message == inbox.taskbar_created || message == WM_DPICHANGED {
            inbox.rebuild.set(true);
            (inbox.wake)();
            return LRESULT(0);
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
