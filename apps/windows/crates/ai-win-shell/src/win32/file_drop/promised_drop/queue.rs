#[cfg_attr(not(windows), allow(dead_code))]
mod budget;
#[cfg(all(windows, test))]
mod native_tests;
#[cfg(windows)]
mod worker;

#[cfg(windows)]
use {
    super::{
        super::{DropAdmission, DropEvent},
        Formats, MAX_DROP_TIME,
    },
    crate::win32::native_window::register_class,
    std::{
        cell::{Cell, RefCell},
        collections::HashMap,
        rc::{Rc, Weak},
        sync::{
            Arc,
            mpsc::{Receiver, SyncSender, TryRecvError, sync_channel},
        },
        time::{Duration, Instant},
    },
    windows::{
        Win32::{
            Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM},
            System::{Com::IDataObject, LibraryLoader::GetModuleHandleW},
            UI::{
                Input::KeyboardAndMouse::{GetAsyncKeyState, VK_ESCAPE},
                WindowsAndMessaging::*,
            },
        },
        core::w,
    },
    worker::{Cancel, Signal, Source},
};

#[cfg(windows)]
const ACK_LIMIT: Duration = Duration::from_millis(30);
#[cfg(windows)]
const PROBE_LIMIT: Duration = Duration::from_secs(2);
#[cfg(windows)]
const HOVER_LIMIT: Duration = Duration::from_secs(120);
#[cfg(windows)]
thread_local! { static WINDOWS: RefCell<HashMap<usize, Weak<Queue>>> = RefCell::default(); }

#[cfg(windows)]
#[derive(Clone, Copy, Eq, PartialEq)]
pub(in crate::win32::file_drop) struct Key {
    pub(in crate::win32::file_drop) document: u64,
    pub(in crate::win32::file_drop) drag: u64,
}

#[cfg(windows)]
#[derive(Clone, Copy, Eq, PartialEq)]
enum Phase {
    Probe,
    Hover { virtual_file: bool },
    Read,
}

#[cfg(windows)]
pub(in crate::win32::file_drop) struct Queue {
    hwnd: HWND,
    notify: Rc<dyn Fn(DropEvent)>,
    admit: Rc<dyn Fn(DropAdmission) -> bool>,
    pending: RefCell<Option<Pending>>,
    serial: Cell<u64>,
}

#[cfg(windows)]
struct Pending {
    signal: Receiver<Signal>,
    read: SyncSender<Option<SyncSender<()>>>,
    cancel: Arc<Cancel>,
    deadline: Instant,
    key: Key,
    phase: Phase,
}

#[cfg(windows)]
impl Queue {
    pub(in crate::win32::file_drop) fn open(
        notify: Rc<dyn Fn(DropEvent)>,
        admit: Rc<dyn Fn(DropAdmission) -> bool>,
    ) -> Option<Rc<Self>> {
        // SAFETY: The private message-only HWND and its weak routing map live on this STA.
        let hwnd = unsafe {
            let instance = HINSTANCE(GetModuleHandleW(None).ok()?.0);
            let name = w!("Atd.FileDropQueue");
            register_class(
                instance,
                name,
                WNDCLASS_STYLES::default(),
                Some(window_proc),
                false,
                false,
            )
            .ok()?;
            CreateWindowExW(
                WINDOW_EX_STYLE(0),
                name,
                w!(""),
                WINDOW_STYLE(0),
                0,
                0,
                0,
                0,
                Some(HWND_MESSAGE),
                None,
                Some(instance),
                None,
            )
            .ok()?
        };
        let queue = Rc::new(Self {
            hwnd,
            notify,
            admit,
            pending: RefCell::new(None),
            serial: Cell::new(0),
        });
        WINDOWS.with_borrow_mut(|windows| windows.insert(hwnd.0 as usize, Rc::downgrade(&queue)));
        Some(queue)
    }

    pub(in crate::win32::file_drop) fn admit(&self, document: u64) -> Option<Key> {
        if self.pending.borrow().is_some() {
            return None;
        }
        let drag = self.serial.get().checked_add(1)?;
        self.serial.set(drag);
        (self.admit)(DropAdmission::Offer { document, drag }).then_some(Key { document, drag })
    }

    fn current(&self, Key { document, drag }: Key) -> bool {
        (self.admit)(DropAdmission::Continue { document, drag })
    }

    pub(in crate::win32::file_drop) fn probe(
        &self,
        key: Key,
        data: &IDataObject,
        formats: Formats,
        png: u16,
    ) -> bool {
        let Ok(reference) = Source::drag(data) else {
            self.leave(key);
            return false;
        };
        self.start(key, reference, formats, png, Phase::Probe)
    }

    pub(in crate::win32::file_drop) fn paste(
        &self,
        key: Key,
        sequence: usize,
        formats: Formats,
        png: u16,
    ) -> bool {
        self.start(key, Source::Paste(sequence), formats, png, Phase::Read)
    }

    fn start(&self, key: Key, source: Source, formats: Formats, png: u16, phase: Phase) -> bool {
        if self.pending.borrow().is_some() || !self.current(key) {
            self.leave(key);
            return false;
        }
        let (send, signal) = sync_channel(2);
        let (read, commands) = sync_channel(1);
        let cancel = Arc::new(Cancel::default());
        // SAFETY: The queue timer targets our own STA message-only HWND.
        if unsafe { SetTimer(Some(self.hwnd), 1, 25, None) } == 0 {
            self.leave(key);
            return false;
        }
        if !worker::start(source, formats, png, cancel.clone(), commands, send) {
            self.stop_timer();
            self.leave(key);
            return false;
        }
        let limit = if phase == Phase::Probe {
            PROBE_LIMIT
        } else {
            MAX_DROP_TIME
        };
        self.pending.replace(Some(Pending {
            signal,
            read,
            cancel,
            deadline: Instant::now() + limit,
            key,
            phase,
        }));
        if phase == Phase::Read {
            self.preparing(key, true);
        }
        true
    }

    pub(in crate::win32::file_drop) fn ready(&self, key: Key) -> bool {
        self.tick();
        self.pending.borrow().as_ref().is_some_and(|pending| {
            pending.key == key && matches!(pending.phase, Phase::Hover { .. })
        }) && self.current(key)
    }

    pub(in crate::win32::file_drop) fn drop_offer(&self, key: Key) -> bool {
        if !self.ready(key) {
            self.abandon(key);
            return false;
        }
        let Some(mut pending) = self.pending.borrow_mut().take() else {
            return false;
        };
        let asynchronous = matches!(pending.phase, Phase::Hover { virtual_file: true });
        let (ack, received) = sync_channel(1);
        if pending.read.try_send(asynchronous.then_some(ack)).is_err()
            || (asynchronous && received.recv_timeout(ACK_LIMIT).is_err())
            || !self.current(key)
        {
            self.retire(pending);
            return false;
        }
        pending.phase = Phase::Read;
        pending.deadline = Instant::now() + MAX_DROP_TIME;
        self.pending.replace(Some(pending));
        self.preparing(key, true);
        true
    }

    pub(in crate::win32::file_drop) fn abandon(&self, key: Key) {
        if !self.pending.borrow().as_ref().is_some_and(|p| p.key == key) {
            if self.current(key) {
                self.leave(key);
            }
            return;
        }
        if let Some(pending) = self.pending.take() {
            self.retire(pending);
        }
    }

    fn tick(&self) {
        let Some(mut pending) = self.pending.borrow_mut().take() else {
            return;
        };
        let key = pending.key;
        // SAFETY: Check only the Escape key state without observing unrelated input.
        let escaped = unsafe { GetAsyncKeyState(i32::from(VK_ESCAPE.0)) < 0 };
        if escaped || Instant::now() >= pending.deadline || !self.current(key) {
            // Retire the receiver now. Never let a stalled proxy occupy the next drop.
            self.retire(pending);
            return;
        }
        match pending.signal.try_recv() {
            Ok(Signal::Offer {
                files,
                attachable,
                virtual_file,
            }) if pending.phase == Phase::Probe => {
                pending.phase = Phase::Hover { virtual_file };
                pending.deadline = Instant::now() + HOVER_LIMIT;
                self.pending.replace(Some(pending));
                (self.notify)(DropEvent::Over {
                    document: key.document,
                    drag: key.drag,
                    files,
                    attachable,
                });
            }
            Ok(Signal::Complete(content)) if pending.phase == Phase::Read => {
                if self.current(key) {
                    (self.notify)(DropEvent::Drop {
                        document: key.document,
                        drag: key.drag,
                        content,
                    });
                }
                self.stop_timer();
                self.preparing(key, false);
            }
            Err(TryRecvError::Empty) => {
                self.pending.replace(Some(pending));
            }
            _ => self.retire(pending),
        }
    }

    fn preparing(&self, Key { document, drag }: Key, active: bool) {
        (self.notify)(DropEvent::VirtualPreparing {
            document,
            drag,
            active,
        });
    }

    fn leave(&self, Key { document, drag }: Key) {
        (self.notify)(DropEvent::Leave { document, drag });
    }

    fn retire(&self, pending: Pending) {
        self.stop_timer();
        pending.cancel.stop();
        if pending.phase == Phase::Read {
            self.preparing(pending.key, false);
        } else {
            self.leave(pending.key);
        }
    }

    fn stop_timer(&self) {
        // SAFETY: The timer belongs to this queue's HWND and owning STA.
        let _ = unsafe { KillTimer(Some(self.hwnd), 1) };
    }
}

#[cfg(windows)]
impl Drop for Queue {
    fn drop(&mut self) {
        if let Some(pending) = self.pending.get_mut().take() {
            pending.cancel.stop();
        }
        self.stop_timer();
        // SAFETY: Registration revokes the target before destroying the STA-owned queue HWND.
        let _ = unsafe { DestroyWindow(self.hwnd) };
    }
}

#[cfg(windows)]
unsafe extern "system" fn window_proc(hwnd: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    if message == WM_TIMER && w.0 == 1 {
        if let Some(queue) =
            WINDOWS.with_borrow(|windows| windows.get(&(hwnd.0 as usize)).and_then(Weak::upgrade))
        {
            queue.tick();
        }
        return LRESULT(0);
    }
    if message == WM_NCDESTROY {
        WINDOWS.with_borrow_mut(|windows| windows.remove(&(hwnd.0 as usize)));
    }
    // SAFETY: Forward unchanged native parameters to the default procedure.
    unsafe { DefWindowProcW(hwnd, message, w, l) }
}
