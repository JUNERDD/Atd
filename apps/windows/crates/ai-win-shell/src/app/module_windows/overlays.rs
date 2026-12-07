use super::ModuleWindows;
use ai_win_core::capabilities::surfaces::SurfaceRole;
use windows::Win32::{
    Foundation::HWND,
    UI::WindowsAndMessaging::{SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE},
};

pub(super) fn protect(hwnd: HWND) -> Result<(), String> {
    // SAFETY: Only live, top-level HWNDs owned by this shell on the current STA reach here.
    unsafe { SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) }
        .map_err(|_| "Windows could not exclude an Atd window from capture.".to_owned())
}

impl ModuleWindows {
    pub(crate) fn mini_panel_preferences(&self) -> Result<std::path::PathBuf, String> {
        if self.role != SurfaceRole::Surfaces {
            return Err("Invalid mini panel owner.".into());
        }
        Ok(self.app()?.data.join("mini-panel.json"))
    }
}
mod capture;
pub(crate) mod edge;
mod input;
pub(crate) mod media;
mod picker_order;
mod presentation;
mod style;
pub(crate) use picker_order::PickerOrder;
pub(super) use style::ResultStyle;
mod content;
pub(crate) use content::{ActivityGroup, ActivityRow, Content, ReviewSegment};
mod resources;
pub(crate) use input::Input;
mod window;

use super::renderer_session;
use crate::win32::{
    SystemAppearance,
    windows::{WindowComposition, apply_floating_acrylic},
};
use ai_win_core::capabilities::surfaces::DocumentToken;
use ai_win_relay::environment;
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
};
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2;
use windows::{
    Win32::{
        Foundation::{COLORREF, RECT},
        UI::WindowsAndMessaging::*,
    },
    core::HSTRING,
};

#[derive(Clone, Copy)]
pub(crate) enum Position {
    Top,
    Right,
    Pointer(i32, i32),
    Center,
}

#[derive(Serialize)]
pub(crate) struct Button {
    pub label: String,
    pub dismiss: bool,
    pub primary: bool,
}

#[derive(Serialize)]
pub(crate) struct Card {
    pub identity: String,
    pub title: String,
    pub body: String,
    pub buttons: Vec<Button>,
    pub compact: bool,
    pub working: bool,
}

/// A controller and HWND owned together on the UI apartment. Only this module can allocate
/// the native window. No provider passes a URL, script or HWND into WebView2.
pub(crate) struct Overlay {
    hwnd: HWND,
    windows: ModuleWindows,
    document: DocumentToken,
    position: Position,
    material: RefCell<Option<SystemAppearance>>,
    fill: Cell<COLORREF>,
    stream: RefCell<content::MarkdownStream>,
    media: RefCell<Option<media::Preview>>,
    edge: edge::State,
    web: RefCell<Option<ICoreWebView2>>,
    composition: RefCell<Option<Rc<WindowComposition>>>,
    payload: RefCell<Option<Value>>,
    bounds: Cell<Option<(i32, i32)>>,
    requested_size: Cell<Option<(i32, i32)>>,
    loaded: Cell<bool>,
    failed: Cell<bool>,
    visible: Cell<bool>,
    generation: Cell<u64>,
    painted: Cell<Option<u64>>,
    action: RefCell<Option<(usize, Option<String>)>>,
    cancel_action: RefCell<Option<input::ActionCancellation>>,
    focus: input::Focus,
    hovered: Cell<bool>,
}

impl ModuleWindows {
    pub(crate) fn overlay(
        &self,
        document: DocumentToken,
        position: Position,
    ) -> Result<Rc<Overlay>, String> {
        if self.role != SurfaceRole::Surfaces || self.document(document.surface()) != Some(document)
        {
            return Err("Overlay owner is unavailable.".into());
        }
        let app = self.app()?;
        let environment = app
            .renderer_env
            .borrow()
            .clone()
            .ok_or("WebView2 is starting.")?;
        let surface = content::surface_asset(&app.source);
        let markdown = content::markdown_asset(&app.source);
        let hwnd = window::create().map_err(|e| e.to_string())?;
        let overlay = Rc::new(Overlay {
            hwnd,
            windows: self.clone(),
            document,
            position,
            material: RefCell::default(),
            fill: Cell::new(COLORREF::default()),
            stream: RefCell::default(),
            media: RefCell::default(),
            edge: edge::State::default(),
            web: RefCell::default(),
            composition: RefCell::default(),
            payload: RefCell::default(),
            bounds: Cell::new(None),
            requested_size: Cell::default(),
            loaded: Cell::new(false),
            failed: Cell::new(false),
            visible: Cell::new(false),
            generation: Cell::new(0),
            painted: Cell::new(None),
            action: RefCell::default(),
            cancel_action: RefCell::default(),
            focus: input::Focus::default(),
            hovered: Cell::new(false),
        });
        window::bind(hwnd, &overlay);
        protect(hwnd)?;
        let weak = Rc::downgrade(&overlay);
        environment::create_renderer_controller(&environment.clone(), hwnd, move |result| {
            let Some(owner) = weak.upgrade().filter(|o| o.current()) else {
                if let Ok((_, controller)) = result {
                    // SAFETY: The controller was created on this STA for a now-obsolete request.
                    let _ = unsafe { controller.Close() };
                }
                return;
            };
            let attached = result.and_then(|(input, controller)| {
                let comp = WindowComposition::attach(hwnd, input, controller)?;
                // SAFETY: The controller and top-level webview belong to this live HWND and STA.
                let web = unsafe { comp.controller().CoreWebView2()? };
                comp.visible(false);
                let weak = Rc::downgrade(&owner);
                let failure = Rc::downgrade(&owner);
                let asset_owner = Rc::downgrade(&owner);
                resources::attach(
                    &environment,
                    &web,
                    surface,
                    markdown,
                    asset_owner,
                    Rc::new(move |message| {
                        if let Some(owner) = weak.upgrade().filter(|o| o.current()) {
                            owner.message(&message);
                        }
                    }),
                    move || {
                        if let Some(owner) = failure.upgrade() {
                            owner.failed.set(true);
                            owner.hide();
                        }
                    },
                )?;
                owner.web.replace(Some(web));
                owner.composition.replace(Some(Rc::new(comp)));
                Ok(())
            });
            if attached.is_err() {
                owner.failed.set(true);
                owner.hide();
            }
        })
        .map_err(|e| e.to_string())?;
        Ok(overlay)
    }
}

impl Overlay {
    fn current(&self) -> bool {
        !self.failed.get()
            && self
                .media
                .borrow()
                .as_ref()
                .is_none_or(media::Preview::current)
            && window::owns(self)
            && self.windows.document(self.document.surface()) == Some(self.document)
            && self
                .windows
                .app()
                .is_ok_and(|app| renderer_session(&app, &self.document.surface().into()).is_some())
    }
    fn update_material(&self, appearance: &SystemAppearance) {
        if self.material.borrow().as_ref() != Some(appearance) {
            self.fill.set(apply_floating_acrylic(
                self.hwnd,
                appearance,
                appearance.dark,
            ));
            self.material.replace(Some(appearance.clone()));
            // SAFETY: Repaint only the live HWND owned by this controller.
            let _ = unsafe {
                windows::Win32::Graphics::Gdi::InvalidateRect(Some(self.hwnd), None, false)
            };
        }
    }
    pub(crate) fn available(&self) -> bool {
        self.current() && !self.failed.get()
    }
    pub(crate) fn initialized(&self) -> bool {
        self.available() && self.loaded.get()
    }
    pub(crate) fn ready(&self) -> bool {
        self.initialized()
            && self.visible.get()
            && self.painted.get() == Some(self.generation.get())
    }
    pub(crate) fn hide(&self) {
        self.cancel_edge_drag();
        if window::owns(self) {
            self.focus.restore(self.hwnd);
        }
        self.hovered.set(false);
        self.painted.take();
        self.visible.set(false);
        self.action.take();
        self.cancel_action.take();
        self.payload.take();
        self.stream.take();
        self.media.take();
        if let Some(c) = self.composition.borrow().as_ref() {
            c.visible(false);
        }
        // SAFETY: The overlay owns hwnd until Drop; hiding never activates it.
        unsafe {
            if window::owns(self) {
                let _ = ShowWindow(self.hwnd, SW_HIDE);
            }
        }
    }
    fn publish(&self) -> Result<(), String> {
        if !self.loaded.get() {
            return Ok(());
        }
        let Some((width, height)) = self.bounds.get() else {
            return Ok(());
        };
        let Some(payload) = self.payload.borrow().clone() else {
            return Ok(());
        };
        let c = self
            .composition
            .borrow()
            .clone()
            .ok_or("Overlay is starting.")?;
        let web = self.web.borrow().clone().ok_or("Overlay is starting.")?;
        c.resize(RECT {
            left: 0,
            top: 0,
            right: width,
            bottom: height,
        });
        // SAFETY: Post serialized data only to this fixed document. Show without activating.
        unsafe {
            if payload["markdown"] == true {
                self.stream.borrow_mut().post(&web, payload)
            } else {
                self.stream.take();
                content::post(&web, &payload)
            }
            .map_err(|e| e.to_string())?;
            c.visible(true);
            let _ = ShowWindow(self.hwnd, SW_SHOWNOACTIVATE);
        }
        self.visible.set(true);
        Ok(())
    }
}

impl Drop for Overlay {
    fn drop(&mut self) {
        let owns = window::owns(self);
        if owns {
            self.focus.restore(self.hwnd);
        }
        self.web.get_mut().take();
        self.composition.get_mut().take();
        if owns {
            // SAFETY: This entry still identifies the final owner on the original STA.
            let _ = unsafe { DestroyWindow(self.hwnd) };
        }
    }
}
