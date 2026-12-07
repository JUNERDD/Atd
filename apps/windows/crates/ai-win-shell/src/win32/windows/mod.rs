mod manager;
mod spec;

pub use manager::WindowManager;

pub use spec::{Presentation, Surface};

pub(crate) use super::file_drop::DropAdmission;

use super::{
    appearance::SystemAppearance,
    backdrop::{BackdropCapability, Material},
    chrome_drag::DragRegions,
    composition::Composition,
    dpi_geometry::{Placement, Size},
    file_drop::{self, DropEvent, DropRegistration},
    focus_policy::{self, SystemPanelGuard},
    placement::Monitor,
    wndproc,
};
use ai_win_core::capabilities::surfaces::WindowSignals;
use serde_json::Value;
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::{COLORREF, HWND, LPARAM, RECT, WPARAM},
    Graphics::Gdi::InvalidateRect,
    UI::WindowsAndMessaging::*,
};

#[derive(Debug)]
pub enum WindowEvent {
    Close,
    Quit,
    DisplayChanged,
    DpiChanged,
    AppearanceChanged,
    PositionChanged,
    Active(bool),
    Visibility(bool),
    Files(DropEvent),
}

pub type WindowNotify = Rc<dyn Fn(&Window, WindowEvent)>;

/// Apply the shell's floating-window material and return the background color for painting.
pub(crate) fn apply_floating_acrylic(
    hwnd: HWND,
    system: &SystemAppearance,
    dark: bool,
) -> COLORREF {
    BackdropCapability::apply(hwnd, Material::Acrylic, system, dark).fill(system, dark)
}

pub struct Window {
    pub surface: Surface,
    pub minimum: Size,
    pub presentation: Presentation,
    pub hwnd: Cell<HWND>,
    pub drag: RefCell<DragRegions>,
    pub composition: RefCell<Option<Rc<Composition>>>,
    pub chrome_ready: Cell<bool>,
    pub document: Cell<u64>,
    pub signals: RefCell<WindowSignals>,
    keyboard_click: Cell<Option<Instant>>,
    pub loading_label: Cell<&'static str>,
    pub fill: Cell<COLORREF>,
    pub notify: WindowNotify,
    pub nonclient: bool,
    drop_registration: RefCell<Option<DropRegistration>>,
}

impl Window {
    fn new(
        surface: Surface,
        custom_minimum: Option<Size>,
        presentation: Presentation,
        notify: WindowNotify,
    ) -> Rc<Self> {
        Rc::new(Self {
            minimum: custom_minimum.unwrap_or_else(|| surface.minimum()),
            nonclient: surface != Surface::Onboarding && !presentation.opaque(),
            presentation,
            surface,
            hwnd: Cell::new(HWND::default()),
            drag: RefCell::default(),
            composition: RefCell::default(),
            chrome_ready: Cell::new(false),
            document: Cell::new(0),
            signals: RefCell::default(),
            keyboard_click: Cell::new(None),
            loading_label: Cell::new("Atd"),
            fill: Cell::new(COLORREF(0x00fa_fafa)),
            notify,
            drop_registration: RefCell::default(),
        })
    }

    pub fn attach(&self, composition: Composition) {
        let composition = Rc::new(composition);
        self.composition.replace(Some(composition.clone()));
        self.resize();
        // SAFETY: Both queries refer to the live top-level HWND associated with the controller.
        unsafe {
            let hwnd = self.hwnd.get();
            composition.visible(IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool());
            if GetForegroundWindow() == hwnd {
                composition.focus();
            }
        }
    }

    pub fn resize(&self) {
        let Some(composition) = self.composition.borrow().clone() else {
            return;
        };
        let mut bounds = RECT::default();
        // SAFETY: The live HWND belongs to this STA; bounds is writable.
        if unsafe { GetClientRect(self.hwnd.get(), &mut bounds) }.is_ok() {
            composition.resize(bounds);
        }
    }

    pub fn update_drag(&self, params: &Value) {
        self.drag.borrow_mut().update(params);
        if params.get("chrome").and_then(Value::as_bool) == Some(true) {
            self.mark_ready();
        }
    }

    pub fn mark_ready(&self) {
        if !self.chrome_ready.replace(true) {
            // SAFETY: The HWND was created in this apartment and the invalidation has no borrowed RECT.
            let _ = unsafe { InvalidateRect(Some(self.hwnd.get()), None, false) };
        }
    }

    pub fn navigated(&self) {
        self.signals.borrow_mut().navigated();
        self.document.set(self.document.get().wrapping_add(1));
        self.keyboard_click.set(None);
        self.drag.borrow_mut().clear();
        self.chrome_ready.set(false);
        if let Some(composition) = self.composition.borrow().clone() {
            composition.guide_reset();
        }
    }

    pub fn guide_surface(&self, raw: Value) {
        if self.surface != Surface::Onboarding {
            return;
        }
        let Ok(post) = serde_json::from_value(raw) else {
            return;
        };
        let Some(composition) = self.composition.borrow().clone() else {
            return;
        };
        let mut bounds = RECT::default();
        // SAFETY: Renderer dispatch retained the current guide HWND on its STA; bounds is writable.
        if unsafe { GetClientRect(self.hwnd.get(), &mut bounds) }.is_ok() {
            composition.guide_surface(post, bounds);
        }
    }

    pub fn set_appearance(&self, system: &SystemAppearance, override_dark: Option<bool>) {
        let hwnd = self.hwnd.get();
        let dark = override_dark.unwrap_or(system.dark);
        let fill = if self.presentation.floating() && !self.presentation.opaque() {
            apply_floating_acrylic(hwnd, system, dark)
        } else {
            let material = if self.presentation.opaque() {
                Material::Opaque
            } else {
                self.surface.material()
            };
            BackdropCapability::apply(hwnd, material, system, dark).fill(system, dark)
        };
        self.fill.set(fill);
        // SAFETY: Invalidating a live HWND schedules a paint on this same STA.
        let _ = unsafe { InvalidateRect(Some(hwnd), None, false) };
        if let Some(composition) = self.composition.borrow().clone() {
            composition.color_scheme(override_dark);
            composition.guide_appearance(system);
        }
    }

    pub fn lower_for_system_panel(&self) -> SystemPanelGuard {
        lower_system_panel(self.hwnd.get())
    }

    pub fn takes_foreground(&self) -> bool {
        !self.presentation.floating() && self.surface.takes_foreground()
    }

    pub fn visible(&self) -> bool {
        focus_policy::is_displayed(self.hwnd.get())
    }

    pub fn enable_drop(
        self: &Rc<Self>,
        admit: Rc<dyn Fn(DropAdmission) -> bool>,
    ) -> Result<(), String> {
        let window = Rc::downgrade(self);
        let notify = Rc::new(move |event| {
            if let Some(window) = window.upgrade() {
                (window.notify)(&window, WindowEvent::Files(event));
            }
        });
        let window = Rc::downgrade(self);
        let document = Rc::new(move || window.upgrade().map(|window| window.document.get()));
        self.drop_registration.replace(Some(
            DropRegistration::attach(self.hwnd.get(), notify, document, admit)
                .map_err(|error| error.to_string())?,
        ));
        Ok(())
    }

    pub fn request_paste(&self) -> bool {
        let Some(sequence) = file_drop::clipboard_file_sequence() else {
            return false;
        };
        let registration = self.drop_registration.borrow();
        let Some(registration) = registration.as_ref() else {
            return false;
        };
        if !registration.reserve_paste(self.document.get(), sequence) {
            return false;
        }
        // SAFETY: This posts the clipboard version to our GUI thread. The reservation already
        // holds the original document and service incarnation before the message is queued.
        let posted = unsafe {
            PostMessageW(
                Some(self.hwnd.get()),
                wndproc::PASTE_FILES,
                WPARAM(sequence),
                LPARAM(0),
            )
        }
        .is_ok();
        if !posted {
            registration.cancel_paste(sequence);
        }
        posted
    }

    pub fn paste(&self, sequence: usize) {
        if let Some(registration) = self.drop_registration.borrow().as_ref() {
            registration.paste(sequence);
        }
    }

    pub fn destroy(&self) {
        self.release_native();
        if !self.hwnd.get().is_invalid() {
            // SAFETY: Window belongs to the calling STA and the stored HWND is cleared on NCDESTROY.
            let _ = unsafe { DestroyWindow(self.hwnd.get()) };
        }
    }

    pub fn record_keyboard_click(&self) {
        self.keyboard_click.set(Some(Instant::now()));
    }

    fn take_keyboard_click(&self) -> bool {
        self.keyboard_click
            .take()
            .is_some_and(|click| click.elapsed() <= Duration::from_millis(750))
    }

    pub fn release_native(&self) {
        *self.signals.borrow_mut() = WindowSignals::default();
        drop(self.drop_registration.take());
        drop(self.composition.take());
    }
}

pub struct WindowSpec<'a> {
    pub surface: Surface,
    pub title: &'a str,
    pub size: Option<Size>,
    pub minimum: Option<Size>,
    pub presentation: Presentation,
}

pub fn lower_system_panel(hwnd: HWND) -> SystemPanelGuard {
    SystemPanelGuard::lower(hwnd)
}

pub fn set_topmost(hwnd: HWND, topmost: bool) {
    focus_policy::set_topmost(hwnd, topmost);
}

pub fn monitor_of(hwnd: HWND) -> Option<Monitor> {
    Monitor::of_window(hwnd)
}

pub fn monitor_at_cursor() -> Option<Monitor> {
    Monitor::under_cursor()
}

pub fn choose_placement(value: &Value) -> Result<Placement, String> {
    serde_json::from_value(value.clone()).map_err(|error| error.to_string())
}

pub use crate::win32::composition::Composition as WindowComposition;
