mod progress;

use super::{
    Failure,
    clipboard_data::{self as data, Clipboard, Entry, Privacy},
    clipboard_version::{may_render, may_restore},
    paste_input::{send_paste, stable_release},
    target::{Identity, desktop_ready},
    worker::Gate,
    write_target::{Check, Progress},
};
pub(super) use progress::Dispatch;
use progress::ProgressLedger;
use std::{
    cell::{Cell, RefCell},
    ffi::c_void,
    thread,
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM},
        System::LibraryLoader::GetModuleHandleW,
        UI::WindowsAndMessaging::*,
    },
    core::w,
};

const CLIPBOARD_CLASS: windows::core::PCWSTR = w!("Atd.Selection.Clipboard");
const RENDER_WAIT: Duration = Duration::from_millis(300);
const APPLY_WAIT: Duration = Duration::from_millis(650);
const RESTORE_WAIT: Duration = Duration::from_millis(500);
const MAX_TRANSACTION: Duration = Duration::from_secs(3);

struct Source {
    active: Gate,
    identity: Identity,
    sequence: Cell<u32>,
    rendered: Cell<bool>,
    armed: Cell<bool>,
    entry: RefCell<Option<Entry>>,
}

pub(super) fn write(
    text: String,
    typing: bool,
    identity: Identity,
    gate: Gate,
    collapse: bool,
    revalidate: impl Fn(Check, Duration) -> Result<Progress, Failure>,
) -> Result<(), Failure> {
    let active: Gate =
        std::sync::Arc::new(move || gate() && desktop_ready() && identity.is_foreground());
    if !stable_release(&active) {
        return Err(Failure::Interrupted);
    }
    let source = Source {
        active,
        identity,
        sequence: Cell::new(0),
        rendered: Cell::new(false),
        armed: Cell::new(false),
        entry: RefCell::new(None),
    };
    let window = Window::open(&source).ok_or(Failure::Unavailable)?;
    let privacy = Privacy::register().ok_or(Failure::Unavailable)?;
    let deadline = Instant::now() + MAX_TRANSACTION;
    let clipboard = open_before(&window, deadline, || (source.active)()).ok_or(Failure::Busy)?;
    let original = clipboard
        .snapshot(&|| (source.active)() && Instant::now() < deadline, &privacy)
        .ok_or(Failure::Unavailable)?;
    let version = data::sequence();
    if version == 0 {
        return Err(Failure::Protected);
    }
    source.sequence.set(version);
    drop(clipboard);
    let mut transaction = Transaction {
        window: &window,
        source: &source,
        original: Some(original),
        changed: false,
    };
    let mut ledger = ProgressLedger::default();
    let result = (|| {
        for (index, part) in pieces(&text, typing).into_iter().enumerate() {
            if !ledger.can_dispatch() || !(source.active)() || Instant::now() >= deadline {
                return Err(Failure::Interrupted);
            }
            transaction.stage(part, &privacy, deadline)?;
            let check = Check::Before {
                collapse: index == 0 && collapse,
                text: part.into(),
            };
            if revalidate(check, deadline.saturating_duration_since(Instant::now()))?
                != Progress::Ready
                || !(source.active)()
            {
                return Err(Failure::Interrupted);
            }
            source.armed.set(true);
            let dispatched = send_paste();
            ledger.dispatched(dispatched);
            if dispatched != Dispatch::Queued {
                return Err(Failure::Unavailable);
            }
            transaction.await_render(deadline)?;
            source.armed.set(false);
            transaction.await_application(deadline, &revalidate)?;
            ledger.confirm();
        }
        Ok(())
    })();
    source.armed.set(false);
    source.entry.borrow_mut().take();
    let restored = transaction.restore();
    if restored.is_err() || ledger.attempted() && result.is_err() {
        Err(Failure::Interrupted)
    } else {
        result
    }
}

struct Transaction<'a> {
    window: &'a Window<'a>,
    source: &'a Source,
    original: Option<Vec<Entry>>,
    changed: bool,
}

impl Transaction<'_> {
    fn stage(&mut self, text: &str, privacy: &Privacy, deadline: Instant) -> Result<(), Failure> {
        let markers = privacy.entries().ok_or(Failure::Unavailable)?;
        let data = Entry::unicode(text).ok_or(Failure::Unavailable)?;
        let clipboard =
            open_before(self.window, deadline, || (self.source.active)()).ok_or(Failure::Busy)?;
        if data::sequence() != self.source.sequence.get() || !(self.source.active)() {
            return Err(Failure::Interrupted);
        }
        if !clipboard.clear() {
            return Err(Failure::Unavailable);
        }
        self.changed = true;
        self.source.entry.replace(Some(data));
        self.source.rendered.set(false);
        let offered = markers.into_iter().all(Entry::set) && clipboard.offer_unicode();
        self.source.sequence.set(data::sequence());
        offered.then_some(()).ok_or(Failure::Unavailable)
    }

    fn await_render(&self, deadline: Instant) -> Result<(), Failure> {
        let expires = (Instant::now() + RENDER_WAIT).min(deadline);
        while !(self.source.rendered.get()) {
            if !(self.source.active)() || !data::owned(self.window.0) || Instant::now() >= expires {
                return Err(Failure::Interrupted);
            }
            self.window.pump();
            thread::sleep(Duration::from_millis(8));
        }
        Ok(())
    }

    fn await_application(
        &self,
        deadline: Instant,
        revalidate: &impl Fn(Check, Duration) -> Result<Progress, Failure>,
    ) -> Result<(), Failure> {
        let expires = (Instant::now() + APPLY_WAIT).min(deadline);
        loop {
            let budget = expires.saturating_duration_since(Instant::now());
            if budget.is_zero()
                || !(self.source.active)()
                || !data::owned(self.window.0)
                || data::sequence() != self.source.sequence.get()
            {
                return Err(Failure::Interrupted);
            }
            match revalidate(Check::After, budget)? {
                Progress::Applied => return Ok(()),
                Progress::Pending => {
                    self.window.pump();
                    thread::sleep(Duration::from_millis(16));
                }
                Progress::Ready => return Err(Failure::Interrupted),
            }
        }
    }

    fn restore(&mut self) -> Result<(), Failure> {
        if !self.changed {
            return Ok(());
        }
        let expires = Instant::now() + RESTORE_WAIT;
        loop {
            if !data::owned(self.window.0) {
                // An unrelated application now owns the clipboard. Never replace its contents.
                return Ok(());
            }
            if let Some(clipboard) = Clipboard::open(self.window.0) {
                if !may_restore(
                    self.source.sequence.get(),
                    data::sequence(),
                    data::owned(self.window.0),
                ) {
                    return Err(Failure::Interrupted);
                }
                self.changed = false;
                if !clipboard.clear() {
                    return Err(Failure::Unavailable);
                }
                let mut complete = true;
                for entry in self.original.take().unwrap_or_default() {
                    complete &= entry.set();
                }
                return complete.then_some(()).ok_or(Failure::Unavailable);
            }
            if Instant::now() >= expires {
                return Err(Failure::Unavailable);
            }
            self.window.pump();
            thread::sleep(Duration::from_millis(8));
        }
    }
}

fn open_before(
    window: &Window<'_>,
    deadline: Instant,
    active: impl Fn() -> bool,
) -> Option<Clipboard> {
    while Instant::now() < deadline && active() {
        if let Some(clipboard) = Clipboard::open(window.0) {
            return Some(clipboard);
        }
        window.pump();
        thread::sleep(Duration::from_millis(8));
    }
    None
}

fn pieces(text: &str, typing: bool) -> Vec<&str> {
    if !typing {
        return vec![text];
    }
    let stride = text.len().div_ceil(8).max(32);
    let mut parts = Vec::new();
    let mut from = 0;
    while from < text.len() {
        let mut to = (from + stride).min(text.len());
        while !text.is_char_boundary(to) {
            to += 1;
        }
        if text.as_bytes().get(to - 1) == Some(&b'\r') && text.as_bytes().get(to) == Some(&b'\n') {
            to += 1;
        }
        parts.push(&text[from..to]);
        from = to;
    }
    parts
}

struct Window<'a>(HWND, std::marker::PhantomData<&'a Source>);

impl<'a> Window<'a> {
    fn open(source: &'a Source) -> Option<Self> {
        // SAFETY: The private message-only HWND keeps the borrowed Source until destruction on
        // this very thread. Its registered callback doesn't access any shell STA state.
        unsafe {
            let module = GetModuleHandleW(None).ok()?;
            let instance = HINSTANCE(module.0);
            RegisterClassW(&WNDCLASSW {
                lpfnWndProc: Some(window_proc),
                hInstance: instance,
                lpszClassName: CLIPBOARD_CLASS,
                ..Default::default()
            });
            let handle = CreateWindowExW(
                WINDOW_EX_STYLE(0),
                CLIPBOARD_CLASS,
                w!(""),
                WINDOW_STYLE(0),
                0,
                0,
                0,
                0,
                Some(HWND_MESSAGE),
                None,
                Some(instance),
                Some((source as *const Source).cast::<c_void>()),
            )
            .ok()?;
            Some(Self(handle, std::marker::PhantomData))
        }
    }

    fn pump(&self) {
        let mut msg = MSG::default();
        // SAFETY: Only messages for the private HWND are dispatched on the guarded thread.
        // PeekMessage also delivers synchronous WM_RENDERFORMAT from the actual clipboard read.
        unsafe {
            while PeekMessageW(&mut msg, Some(self.0), 0, 0, PM_REMOVE).as_bool() {
                DispatchMessageW(&msg);
            }
        }
    }
}

impl Drop for Window<'_> {
    fn drop(&mut self) {
        // SAFETY: The HWND and callback's Source still belong to this thread.
        let _ = unsafe { DestroyWindow(self.0) };
    }
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if message == WM_NCCREATE {
        // SAFETY: For WM_NCCREATE, Win32 passes our synchronous CREATESTRUCT, whose parameter is
        // the live Source borrowed by Window until destruction.
        unsafe {
            let create = &*(lparam.0 as *const CREATESTRUCTW);
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, create.lpCreateParams as isize);
        }
        return LRESULT(1);
    }
    if message == WM_RENDERFORMAT && wparam.0 == data::UNICODE as usize {
        // SAFETY: Only our private HWND class stores a borrowed Source in GWLP_USERDATA.
        let source = unsafe { (GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const Source).as_ref() };
        if let Some(source) = source
            && may_render(
                source.armed.get() && (source.active)(),
                data::owned(hwnd) && data::sequence() == source.sequence.get(),
                data::opener().map(|opener| source.identity.owns_clipboard(opener)),
            )
            && let Some(entry) = source.entry.borrow_mut().take()
            && entry.set()
        {
            source.sequence.set(data::sequence());
            source.rendered.set(true);
        }
        return LRESULT(0);
    }
    // SAFETY: Forward unchanged parameters to Win32's default window procedure.
    unsafe { DefWindowProcW(hwnd, message, wparam, lparam) }
}
