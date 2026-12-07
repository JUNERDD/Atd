use super::{app_loop::App, renderer};
use crate::win32::Window;
use ai_win_core::capabilities::surfaces::{WindowActions, WindowSignal};
use std::{
    cell::{Cell, RefCell},
    rc::{Rc, Weak},
};

const ACTIONS_PER_TURN: usize = 8;

type Action = Box<dyn FnOnce(&Rc<App>, &Rc<Window>)>;

struct Pending {
    window: Weak<Window>,
    document: u64,
    run: Action,
}

/// WebView2 invokes its STA callbacks serially and forbids nested modal loops inside one.
/// Queue host effects until the normal Win32 pump regains control, then recheck their document.
#[derive(Default)]
pub struct Deferred {
    pending: RefCell<WindowActions<Pending>>,
    signals: Cell<bool>,
}

impl Deferred {
    pub fn submit<T: 'static>(
        &self,
        app: &App,
        window: &Rc<Window>,
        value: T,
        run: impl FnOnce(&Rc<App>, &Rc<Window>, T) + 'static,
    ) -> Result<(), T> {
        let mut pending = self.pending.borrow_mut();
        pending.retain(|command| {
            command.window.upgrade().is_some_and(|window| {
                window.document.get() == command.document && !window.hwnd.get().is_invalid()
            })
        });
        if app.quitting.get() {
            return Err(value);
        }
        pending.push_from(value, |value| Pending {
            window: Rc::downgrade(window),
            document: window.document.get(),
            run: Box::new(move |app, window| run(app, window, value)),
        })?;
        drop(pending);
        (app.wake)();
        Ok(())
    }

    pub fn submit_ready(&self, app: &App, window: &Window) {
        if !app.quitting.get()
            && app.owns_window(window)
            && window
                .signals
                .borrow_mut()
                .signal_ready(window.document.get())
        {
            self.signals_pending(app);
        }
    }

    pub fn submit_failure(&self, app: &App, window: &Window, error: String) {
        if !app.quitting.get()
            && app.owns_window(window)
            && window.signals.borrow_mut().signal_failure(error)
        {
            self.signals_pending(app);
        }
    }

    fn signals_pending(&self, app: &App) {
        if !self.signals.replace(true) {
            (app.wake)();
        }
    }

    pub fn run_signals(&self, app: &Rc<App>) {
        if !self.signals.replace(false) {
            return;
        }
        for window in app.windows.all() {
            if app.quitting.get() {
                return;
            }
            let live = app.owns_window(&window);
            let signal = window
                .signals
                .borrow_mut()
                .take(window.document.get(), live);
            match signal {
                Some(WindowSignal::Ready) => renderer::replay(app, &window),
                Some(WindowSignal::Failed(error)) => app.window_failed(&window.surface, error),
                None => {}
            }
        }
    }

    pub fn run(&self, app: &Rc<App>) {
        for _ in 0..ACTIONS_PER_TURN {
            if app.quitting.get() {
                return;
            }
            self.run_signals(app);
            if app.quitting.get() || self.signals.get() {
                return;
            }
            let next = self.pending.borrow_mut().pop();
            let Some(next) = next else { return };
            if let Some(window) = next.window.upgrade()
                && !window.hwnd.get().is_invalid()
                && window.document.get() == next.document
            {
                (next.run)(app, &window);
            }
        }
        if !self.pending.borrow().is_empty() {
            (app.wake)();
        }
    }
}
