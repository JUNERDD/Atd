use ai_win_relay::control_stream::{ControlEvent, ControlReply};
use std::{
    cell::RefCell,
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use windows::Win32::{
    Foundation::{HWND, LPARAM, WPARAM},
    System::Threading::GetCurrentThreadId,
    UI::WindowsAndMessaging::*,
};

const MAX_ACTIVE_CALLS: usize = 128;

type CallKey = (u64, String);

#[derive(Default)]
struct Active {
    calls: HashMap<CallKey, Arc<AtomicBool>>,
    closed: bool,
}

#[derive(Clone, Default)]
pub(super) struct Calls(Arc<Mutex<Active>>);

/// A capability operation loses authority when the service cancels its ID or the generation ends.
#[derive(Debug, Clone)]
pub struct Invocation {
    live: Arc<AtomicBool>,
    reply: ControlReply,
}

impl Invocation {
    pub fn is_active(&self) -> bool {
        self.live.load(Ordering::Acquire) && self.reply.is_connected()
    }

    pub fn generation(&self) -> u64 {
        self.reply.generation()
    }
}

impl Calls {
    /// Returns whether the ordinary control inbox should enqueue the event.
    pub(super) fn observe(&self, event: &ControlEvent) -> bool {
        let mut active = self.0.lock().expect("capability calls");
        match event {
            ControlEvent::Disconnected { generation } => active.calls.retain(|(g, _), flag| {
                if g == generation {
                    flag.store(false, Ordering::Release);
                }
                g != generation
            }),
            ControlEvent::Frame { frame, reply } => {
                let generation = reply.generation();
                match frame["type"].as_str() {
                    Some("capability.call") => {
                        let Some(id) = frame["call"]["id"].as_str() else {
                            return false;
                        };
                        let key = (generation, id.into());
                        if active.closed || active.calls.contains_key(&key) {
                            reply.disconnect();
                            return false;
                        }
                        if active.calls.len() == MAX_ACTIVE_CALLS {
                            drop(active);
                            super::control::busy(frame, reply);
                            return false;
                        }
                        active.calls.insert(key, Arc::new(true.into()));
                    }
                    Some("capability.cancel") => {
                        if let Some(id) = frame["id"].as_str()
                            && let Some(flag) = active.calls.get(&(generation, id.into()))
                        {
                            // Leave the marker in place until this exact queued or running call
                            // drains, so a duplicate ID cannot reactivate the old invocation.
                            flag.store(false, Ordering::Release);
                        }
                        return false;
                    }
                    _ => {}
                }
            }
            _ => {}
        }
        true
    }

    pub(super) fn invocation(&self, reply: &ControlReply, id: &str) -> Option<Invocation> {
        let active = self.0.lock().expect("capability calls");
        let live = active.calls.get(&(reply.generation(), id.into()))?.clone();
        Some(Invocation {
            live,
            reply: reply.clone(),
        })
    }

    pub(super) fn finish(&self, generation: u64, id: &str) {
        let mut active = self.0.lock().expect("capability calls");
        if let Some(flag) = active.calls.remove(&(generation, id.into())) {
            flag.store(false, Ordering::Release);
        }
    }

    pub(super) fn close(&self) {
        let mut active = self.0.lock().expect("capability calls");
        active.closed = true;
        for flag in active.calls.drain().map(|(_, flag)| flag) {
            flag.store(false, Ordering::Release);
        }
    }
}

struct Dialog {
    timer: usize,
    owner: HWND,
    invocation: Invocation,
}
thread_local! {static WATCH:RefCell<Option<Dialog>>=const {RefCell::new(None)};}

pub struct Watch(usize);
impl Watch {
    pub fn start(owner: HWND, invocation: &Invocation) -> Option<Self> {
        // SAFETY: The timer callback and watch live on this STA. A dialog's nested Windows
        // message loop dispatches timer procs even while the outer app_loop cannot drain events.
        if WATCH.with(|slot| slot.borrow().is_some()) {
            return None;
        }
        // SAFETY: The timer and its callback are confined to this UI thread.
        let timer = unsafe { SetTimer(None, 0, 80, Some(cancel_dialog)) };
        if timer == 0 {
            return None;
        }
        WATCH.with(|slot| {
            *slot.borrow_mut() = Some(Dialog {
                timer,
                owner,
                invocation: invocation.clone(),
            })
        });
        Some(Self(timer))
    }
}
impl Drop for Watch {
    fn drop(&mut self) {
        WATCH.with(|s| s.borrow_mut().take());
        // SAFETY: This thread owns the timer returned by SetTimer.
        unsafe {
            let _ = KillTimer(None, self.0);
        }
    }
}

unsafe extern "system" fn cancel_dialog(_: HWND, _: u32, id: usize, _: u32) {
    let owner = WATCH.with(|slot| {
        let watch = slot.try_borrow().ok()?;
        let w = watch.as_ref()?;
        (w.timer == id && !w.invocation.is_active()).then_some(w.owner)
    });
    let Some(owner) = owner else { return };
    // SAFETY: Close only the native dialog directly owned by this specific window and UI thread.
    unsafe {
        let dialog = GetLastActivePopup(owner);
        if dialog == owner
            || GetWindow(dialog, GW_OWNER).ok() != Some(owner)
            || GetWindowThreadProcessId(dialog, None) != GetCurrentThreadId()
        {
            return;
        }
        let mut buffer = [0u16; 16];
        let len = GetClassNameW(dialog, &mut buffer);
        if len == 6 && buffer[..6] == [35, 51, 50, 55, 55, 48] {
            let _ = PostMessageW(Some(dialog), WM_CLOSE, WPARAM(0), LPARAM(0));
        }
    }
}

pub fn still_active() -> bool {
    WATCH.with(|s| s.borrow().as_ref().is_none_or(|w| w.invocation.is_active()))
}
