use super::{Surface, Window, WindowNotify, WindowSpec};
use crate::win32::{
    dpi_geometry::{self, Rect},
    focus_policy::{self, FocusPolicy},
    placement::{Monitor, PanelPreferences},
    wndproc,
};
use std::{cell::RefCell, collections::HashMap, rc::Rc};
use windows::Win32::{Graphics::Gdi::UpdateWindow, UI::WindowsAndMessaging::*};

#[derive(Default)]
pub struct WindowManager {
    windows: RefCell<HashMap<Surface, Rc<Window>>>,
    focus: FocusPolicy,
}

impl WindowManager {
    pub fn create(
        &self,
        window: WindowSpec<'_>,
        prefs: &PanelPreferences,
        notify: WindowNotify,
    ) -> Result<Rc<Window>, String> {
        if self.windows.borrow().contains_key(&window.surface) {
            return Err("This window is already open.".into());
        }
        let monitor = Monitor::under_cursor().ok_or("No display is available.")?;
        let mut frame = window.surface.frame(&monitor, prefs, window.size);
        if let Some(minimum) = window.minimum {
            frame.width = frame
                .width
                .max(dpi_geometry::pixels(minimum.width, monitor.dpi));
            frame.height = frame
                .height
                .max(dpi_geometry::pixels(minimum.height, monitor.dpi));
            frame = dpi_geometry::constrain(monitor.work, frame);
        }
        let instance = Window::new(window.surface, window.minimum, window.presentation, notify);
        wndproc::create(&instance, window.title, frame).map_err(|error| error.to_string())?;
        self.windows
            .borrow_mut()
            .insert(instance.surface.clone(), instance.clone());
        Ok(instance)
    }

    pub fn get(&self, surface: &Surface) -> Option<Rc<Window>> {
        self.windows.borrow().get(surface).cloned()
    }

    pub fn all(&self) -> Vec<Rc<Window>> {
        self.windows.borrow().values().cloned().collect()
    }

    pub fn show(&self, window: &Window, activate: bool) {
        let hwnd = window.hwnd.get();
        if activate {
            self.focus.before_activation();
        }
        // SAFETY: The window belongs to this UI apartment. Nonactivating surfaces can only take
        // focus explicitly via SetForegroundWindow, never as a side effect of showing.
        unsafe {
            if IsIconic(hwnd).as_bool() {
                let _ = ShowWindow(hwnd, SW_RESTORE);
            } else {
                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            }
            let _ = UpdateWindow(hwnd);
        }
        if activate {
            self.activate(window);
        }
    }

    pub fn activate_clicked_editor(&self, window: &Window) {
        if !window.takes_foreground() && window.visible() && window.take_keyboard_click() {
            self.activate(window);
        }
    }

    fn activate(&self, window: &Window) {
        if self.focus.taking_keyboard(window.hwnd.get())
            && let Some(composition) = window.composition.borrow().clone()
        {
            composition.focus();
        }
    }

    pub fn place(&self, window: &Window, frame: Rect) {
        wndproc::place(window.hwnd.get(), frame);
    }

    pub fn hide(&self, window: &Window) {
        let hwnd = window.hwnd.get();
        let restore = self.focus.was_foreground(hwnd);
        // SAFETY: The handle belongs to this UI apartment; hiding does not destroy the controller.
        let _ = unsafe { ShowWindow(hwnd, SW_HIDE) };
        if restore {
            self.restore(window);
        }
    }

    pub fn close(&self, surface: &Surface) {
        let window = self.windows.borrow_mut().remove(surface);
        if let Some(window) = window {
            let departing = window.hwnd.get();
            let restore = self.focus.was_foreground(departing);
            if restore {
                // SAFETY: Hide before choosing a successor so obscured candidates may be tested.
                let _ = unsafe { ShowWindow(departing, SW_HIDE) };
                self.restore(&window);
            }
            window.destroy();
        }
    }

    fn restore(&self, departing: &Window) {
        let candidates = self.all();
        let next = candidates.iter().find(|window| {
            window.hwnd.get() != departing.hwnd.get()
                && window.takes_foreground()
                && focus_policy::unoccluded(window.hwnd.get())
        });
        self.focus.restore(next.map(|window| window.hwnd.get()));
    }

    pub fn close_all(&self) {
        let windows = std::mem::take(&mut *self.windows.borrow_mut());
        for window in windows.into_values() {
            window.destroy();
        }
    }
}
