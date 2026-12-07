use super::{Formats, ImportedPaths, MAX_DROP_TIME};
use crate::win32::{DropContent, DropEvent};
use std::{
    cell::RefCell,
    collections::HashMap,
    rc::{Rc, Weak},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, TryRecvError, sync_channel},
    },
    thread,
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Foundation::{
            E_ABORT, E_FAIL, ERROR_CLASS_ALREADY_EXISTS, GetLastError, HINSTANCE, HWND, LPARAM,
            LRESULT, S_OK, WPARAM,
        },
        System::{
            Com::{
                COINIT_MULTITHREADED, CoCancelCall, CoDisableCallCancellation,
                CoEnableCallCancellation, CoInitializeEx, CoUninitialize, IDataObject,
            },
            LibraryLoader::GetModuleHandleW,
            Ole::{DROPEFFECT_COPY, DROPEFFECT_NONE},
            Threading::GetCurrentThreadId,
        },
        UI::{
            Input::KeyboardAndMouse::{GetAsyncKeyState, VK_ESCAPE},
            Shell::IDataObjectAsyncCapability,
            WindowsAndMessaging::*,
        },
    },
    core::{AgileReference, Interface, w},
};

const ADMISSION_LIMIT: Duration = Duration::from_millis(30);

thread_local! { static WINDOWS: RefCell<HashMap<usize, Weak<Queue>>> = RefCell::default(); }

pub(crate) struct Queue {
    hwnd: HWND,
    notify: Rc<dyn Fn(DropEvent)>,
    document: Rc<dyn Fn() -> Option<u64>>,
    pending: RefCell<Option<Pending>>,
}

struct Pending {
    result: Receiver<ImportedPaths>,
    cancel: Arc<Cancel>,
    started: Instant,
    document: u64,
    drag: u64,
}

#[derive(Default)]
struct Cancel {
    stopped: AtomicBool,
    thread: Mutex<Option<u32>>,
}

impl Cancel {
    fn active(&self) -> bool {
        !self.stopped.load(Ordering::Acquire)
    }

    fn stop(&self) {
        if !self.stopped.swap(true, Ordering::AcqRel)
            && let Ok(binding) = self.thread.lock()
            && let Some(thread) = *binding
        {
            // SAFETY: Our COM worker registered this thread ID and cannot release it while
            // we hold the binding lock. Zero timeout doesn't wait for the source's completion.
            let _ = unsafe { CoCancelCall(thread, 0) };
        }
    }
}

impl Queue {
    pub(crate) fn open(
        notify: Rc<dyn Fn(DropEvent)>,
        document: Rc<dyn Fn() -> Option<u64>>,
    ) -> Option<Rc<Self>> {
        // SAFETY: This apartment creates a private message-only HWND. All callbacks access the
        // queue through an STA-local weak map and cannot outlive the HWND.
        let hwnd = unsafe {
            let instance = HINSTANCE(GetModuleHandleW(None).ok()?.0);
            let name = w!("Atd.PromisedDrop");
            if RegisterClassW(&WNDCLASSW {
                hInstance: instance,
                lpszClassName: name,
                lpfnWndProc: Some(window_proc),
                ..Default::default()
            }) == 0
                && GetLastError() != ERROR_CLASS_ALREADY_EXISTS
            {
                return None;
            }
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
            document,
            pending: RefCell::new(None),
        });
        WINDOWS.with_borrow_mut(|windows| windows.insert(hwnd.0 as usize, Rc::downgrade(&queue)));
        Some(queue)
    }

    pub(crate) fn busy(&self) -> bool {
        self.pending.borrow().is_some()
    }

    pub(crate) fn start(
        &self,
        data: &IDataObject,
        formats: Formats,
        document: u64,
        drag: u64,
    ) -> bool {
        if self.busy() || (self.document)() != Some(document) {
            return false;
        }
        let Ok(source) = AgileReference::new(data) else {
            return false;
        };
        // SAFETY: The WM_TIMER callback will run on the thread that owns our private HWND.
        if unsafe { SetTimer(Some(self.hwnd), 1, 50, None) } == 0 {
            return false;
        }
        let (ready, admission) = sync_channel(1);
        let (deliver, result) = sync_channel(1);
        let cancel = Arc::new(Cancel::default());
        let work = cancel.clone();
        let worker = thread::Builder::new()
            .name("windows-ole-virtual-drop".into())
            .spawn(move || {
                let staged = Apartment::enter()
                    .and_then(|_apartment| resolve(source, formats, &work, ready))
                    .unwrap_or_else(ImportedPaths::unavailable);
                let _ = deliver.send(staged);
            });
        if worker.is_err() {
            self.stop_timer();
            return false;
        }
        // OLE needs StartOperation before the Drop callback succeeds. All provider negotiation
        // runs on the MTA, with only this tightly bounded admission acknowledgment on the STA.
        let admitted =
            admission.recv_timeout(ADMISSION_LIMIT).is_ok() && (self.document)() == Some(document);
        if !admitted {
            cancel.stop();
        }
        self.pending.replace(Some(Pending {
            result,
            cancel,
            started: Instant::now(),
            document,
            drag,
        }));
        if admitted {
            (self.notify)(DropEvent::VirtualPreparing {
                document,
                drag,
                active: true,
            });
        }
        admitted
    }

    fn tick(&self) {
        let Some(pending) = self.pending.borrow_mut().take() else {
            return;
        };
        // SAFETY: Tests only whether Escape is currently held, without consuming input.
        let escaped = unsafe { GetAsyncKeyState(i32::from(VK_ESCAPE.0)) < 0 };
        let deadline = pending.started.elapsed() >= MAX_DROP_TIME;
        let stopped = DropEvent::VirtualPreparing {
            document: pending.document,
            drag: pending.drag,
            active: false,
        };
        if (escaped || deadline || (self.document)() != Some(pending.document))
            && pending.cancel.active()
        {
            pending.cancel.stop();
            (self.notify)(DropEvent::VirtualPreparing {
                document: pending.document,
                drag: pending.drag,
                active: false,
            });
        }
        match pending.result.try_recv() {
            Ok(batch) => {
                self.stop_timer();
                if pending.cancel.active() {
                    (self.notify)(DropEvent::Drop {
                        document: pending.document,
                        drag: pending.drag,
                        content: DropContent::Paths(batch),
                    });
                }
                (self.notify)(stopped);
            }
            Err(TryRecvError::Empty) => {
                self.pending.replace(Some(pending));
            }
            Err(TryRecvError::Disconnected) => {
                self.stop_timer();
                (self.notify)(stopped);
            }
        }
    }

    fn stop_timer(&self) {
        // SAFETY: Our queue owns this timer and only runs it on the registering STA.
        let _ = unsafe { KillTimer(Some(self.hwnd), 1) };
    }
}

impl Drop for Queue {
    fn drop(&mut self) {
        if let Some(pending) = self.pending.get_mut().take() {
            pending.cancel.stop();
        }
        self.stop_timer();
        // SAFETY: DropRegistration releases the queue on the HWND's owning STA.
        let _ = unsafe { DestroyWindow(self.hwnd) };
    }
}

fn resolve(
    source: AgileReference<IDataObject>,
    formats: Formats,
    cancel: &Cancel,
    admitted: std::sync::mpsc::SyncSender<()>,
) -> Option<ImportedPaths> {
    // SAFETY: The worker itself owns this OS thread and its COM apartment.
    *cancel.thread.lock().ok()? = Some(unsafe { GetCurrentThreadId() });
    let _thread = ThreadMarker(cancel);
    let data = source.resolve().ok()?;
    let operation = data.cast::<IDataObjectAsyncCapability>().ok()?;
    if !cancel.active() {
        return None;
    }
    // SAFETY: The operation proxy lives on this dedicated MTA. We only query its async contract.
    let permitted = unsafe { operation.GetAsyncMode() }.is_ok_and(|mode| mode.as_bool());
    if !permitted || !cancel.active() {
        return None;
    }
    // SAFETY: The source explicitly enabled async extraction. The worker balances this call
    // with EndOperation immediately after the handoff finishes or is withdrawn.
    unsafe { operation.StartOperation(None) }.ok()?;
    let batch = if cancel.active() && admitted.send(()).is_ok() {
        Some(formats.receive(&data, || cancel.active()))
    } else {
        None
    };
    let (status, effect) = match (&batch, cancel.active()) {
        (_, false) => (E_ABORT, DROPEFFECT_NONE),
        (Some(batch), true) if !batch.paths.is_empty() => (S_OK, DROPEFFECT_COPY),
        _ => (E_FAIL, DROPEFFECT_NONE),
    };
    // SAFETY: This worker balances its successful StartOperation on the same COM proxy even
    // when the STA declined the admission or the source provided no readable content.
    let _ = unsafe { operation.EndOperation(status, None, effect.0) };
    batch
}

struct ThreadMarker<'a>(&'a Cancel);

impl Drop for ThreadMarker<'_> {
    fn drop(&mut self) {
        if let Ok(mut binding) = self.0.thread.lock() {
            binding.take();
        }
    }
}

struct Apartment(bool);

impl Apartment {
    fn enter() -> Option<Self> {
        // SAFETY: Only the private worker thread initializes this MTA, before resolving proxies.
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok().ok()?;
            Some(Self(CoEnableCallCancellation(None).is_ok()))
        }
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: COM proxies have already dropped on this same apartment.
        unsafe {
            if self.0 {
                let _ = CoDisableCallCancellation(None);
            }
            CoUninitialize();
        }
    }
}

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
    // SAFETY: The native default procedure synchronously handles unchanged parameters.
    unsafe { DefWindowProcW(hwnd, message, w, l) }
}
