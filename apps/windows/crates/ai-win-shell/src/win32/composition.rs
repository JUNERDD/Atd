use super::{appearance::SystemAppearance, guide::GuideComposition, guide_surface::GuidePost};
use std::{cell::Cell, mem::size_of};
use webview2_com::{CursorChangedEventHandler, Microsoft::Web::WebView2::Win32::*};
use windows::{
    Win32::{
        Foundation::{HWND, LPARAM, POINT, RECT, WPARAM},
        Graphics::{
            DirectComposition::{
                DCompositionCreateDevice, IDCompositionDevice, IDCompositionTarget,
                IDCompositionVisual,
            },
            Dxgi::IDXGIDevice,
            Gdi::ScreenToClient,
        },
        UI::{
            Controls::WM_MOUSELEAVE,
            Input::KeyboardAndMouse::{
                GetCapture, ReleaseCapture, SetCapture, TME_LEAVE, TRACKMOUSEEVENT, TrackMouseEvent,
            },
            WindowsAndMessaging::*,
        },
    },
    core::{IUnknown, Interface, Result},
};

#[derive(Debug)]
pub struct Composition {
    controller: ICoreWebView2Controller,
    input: ICoreWebView2CompositionController,
    host: VisualHost,
    cursor_event: i64,
    tracking_mouse: Cell<bool>,
}

#[derive(Debug)]
enum VisualHost {
    Direct {
        device: IDCompositionDevice,
        _target: IDCompositionTarget,
        _visual: IDCompositionVisual,
    },
    Guide(GuideComposition),
}

impl VisualHost {
    fn attach(hwnd: HWND, guide: bool) -> Result<(Self, IUnknown)> {
        if guide {
            let (host, visual) = GuideComposition::attach(hwnd)?;
            return Ok((Self::Guide(host), visual));
        }
        // SAFETY: The HWND is live and both the target and its visual remain on this STA.
        unsafe {
            let device: IDCompositionDevice = DCompositionCreateDevice(None::<&IDXGIDevice>)?;
            let target = device.CreateTargetForHwnd(hwnd, false)?;
            let visual = device.CreateVisual()?;
            target.SetRoot(&visual)?;
            let root = visual.cast()?;
            Ok((
                Self::Direct {
                    device,
                    _target: target,
                    _visual: visual,
                },
                root,
            ))
        }
    }
}

impl Composition {
    pub fn attach(
        hwnd: HWND,
        input: ICoreWebView2CompositionController,
        controller: ICoreWebView2Controller,
    ) -> Result<Self> {
        Self::attach_host(hwnd, input, controller, false)
    }

    pub fn attach_guide(
        hwnd: HWND,
        input: ICoreWebView2CompositionController,
        controller: ICoreWebView2Controller,
    ) -> Result<Self> {
        Self::attach_host(hwnd, input, controller, true)
    }

    fn attach_host(
        hwnd: HWND,
        input: ICoreWebView2CompositionController,
        controller: ICoreWebView2Controller,
        guide: bool,
    ) -> Result<Self> {
        let (host, visual) = VisualHost::attach(hwnd, guide)?;
        // SAFETY: WebView2 and composition objects belong to this STA and hwnd remains alive
        // until the composition is released. No asynchronous callback borrows stack storage.
        unsafe {
            input.SetRootVisualTarget(&visual)?;
            if let VisualHost::Direct { device, .. } = &host {
                // Commit after WebView2 adds its subtree to the DirectComposition root.
                device.Commit()?;
            }
            controller
                .cast::<ICoreWebView2Controller2>()?
                .SetDefaultBackgroundColor(COREWEBVIEW2_COLOR {
                    A: 0,
                    R: 0,
                    G: 0,
                    B: 0,
                })?;
            controller
                .cast::<ICoreWebView2Controller4>()?
                .SetAllowExternalDrop(false)?;
            let cursor_events = CursorChangedEventHandler::create(Box::new(|sender, _| {
                if let Some(sender) = sender {
                    let mut cursor = HCURSOR::default();
                    sender.Cursor(&mut cursor)?;
                    if !cursor.is_invalid() {
                        SetCursor(Some(cursor));
                    }
                }
                Ok(())
            }));
            let mut cursor_event = 0;
            input.add_CursorChanged(&cursor_events, &mut cursor_event)?;
            Ok(Self {
                controller,
                input,
                host,
                cursor_event,
                tracking_mouse: Cell::new(false),
            })
        }
    }

    pub fn controller(&self) -> &ICoreWebView2Controller {
        &self.controller
    }

    pub fn resize(&self, bounds: RECT) {
        // SAFETY: The caller calculated live client geometry in physical pixels on this STA.
        let _ = unsafe { self.controller.SetBounds(bounds) };
        if let VisualHost::Guide(guide) = &self.host {
            let _ = guide.resize(self.css_scale(), extent(bounds));
        }
    }

    pub fn guide_surface(&self, post: GuidePost, bounds: RECT) {
        if let VisualHost::Guide(guide) = &self.host
            && let Err(error) = guide.update(post, self.css_scale(), extent(bounds))
        {
            eprintln!("Could not place the welcome guide material: {error}");
        }
    }

    pub fn guide_reset(&self) {
        if let VisualHost::Guide(guide) = &self.host {
            let _ = guide.reset();
        }
    }

    pub fn guide_appearance(&self, system: &SystemAppearance) {
        if let VisualHost::Guide(guide) = &self.host
            && let Err(error) = guide.appearance(system)
        {
            eprintln!("Could not update the welcome guide material: {error}");
        }
    }

    fn css_scale(&self) -> f64 {
        let (mut dpi_scale, mut zoom) = (1.0, 1.0);
        // SAFETY: The controller is owned by this STA and both output numbers are writable.
        unsafe {
            if let Ok(scaling) = self.controller.cast::<ICoreWebView2Controller3>() {
                let _ = scaling.RasterizationScale(&mut dpi_scale);
            }
            let _ = self.controller.ZoomFactor(&mut zoom);
        }
        dpi_scale * zoom
    }

    pub fn visible(&self, visible: bool) {
        // SAFETY: The controller is alive on its originating apartment.
        let _ = unsafe { self.controller.SetIsVisible(visible) };
    }

    pub fn focus(&self) {
        // SAFETY: Called on the controller's STA after explicit activation or foreground focus.
        let _ = unsafe {
            self.controller
                .MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC)
        };
    }

    pub fn parent_moved(&self) {
        // SAFETY: The controller is alive on its originating apartment.
        let _ = unsafe { self.controller.NotifyParentWindowPositionChanged() };
    }

    pub fn color_scheme(&self, dark: Option<bool>) {
        // SAFETY: All COM objects are used on the STA that owns their parent controller.
        let profile = unsafe {
            self.controller
                .CoreWebView2()
                .and_then(|webview| webview.cast::<ICoreWebView2_13>())
                .and_then(|webview| webview.Profile())
        };
        if let Ok(profile) = profile {
            let scheme = match dark {
                Some(true) => COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK,
                Some(false) => COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT,
                None => COREWEBVIEW2_PREFERRED_COLOR_SCHEME_AUTO,
            };
            // SAFETY: Scheme is a valid enumeration for this live profile on its STA.
            let _ = unsafe { profile.SetPreferredColorScheme(scheme) };
        }
    }

    pub fn cursor(&self) -> bool {
        let mut cursor = HCURSOR::default();
        // SAFETY: The cursor output is writable and its ownership stays with WebView2.
        unsafe {
            self.input.Cursor(&mut cursor).is_ok() && !cursor.is_invalid() && {
                SetCursor(Some(cursor));
                true
            }
        }
    }

    pub fn mouse(&self, hwnd: HWND, message: u32, keys: WPARAM, position: LPARAM) -> bool {
        let buttons = [
            WM_LBUTTONDOWN,
            WM_LBUTTONUP,
            WM_LBUTTONDBLCLK,
            WM_RBUTTONDOWN,
            WM_RBUTTONUP,
            WM_RBUTTONDBLCLK,
            WM_MBUTTONDOWN,
            WM_MBUTTONUP,
            WM_MBUTTONDBLCLK,
            WM_XBUTTONDOWN,
            WM_XBUTTONUP,
            WM_XBUTTONDBLCLK,
        ];
        let mut point = signed_point(position);
        let key_bits = keys.0 as u16;
        let mut data = 0;
        // SAFETY: Coordinates are from Win32 mouse messages for this live HWND. Input is
        // forwarded on the controller's STA with no ownership transfer.
        unsafe {
            match message {
                WM_MOUSEMOVE => self.track_mouse(hwnd),
                WM_MOUSELEAVE => self.tracking_mouse.set(false),
                WM_MOUSEWHEEL | WM_MOUSEHWHEEL => {
                    let _ = ScreenToClient(hwnd, &mut point);
                    data = (keys.0 >> 16) as i16 as i32 as u32;
                }
                message if buttons.contains(&message) => {
                    if matches!(message, WM_XBUTTONDOWN | WM_XBUTTONUP | WM_XBUTTONDBLCLK) {
                        data = (keys.0 >> 16) as u16 as u32;
                    }
                    if matches!(
                        message,
                        WM_LBUTTONDOWN | WM_RBUTTONDOWN | WM_MBUTTONDOWN | WM_XBUTTONDOWN
                    ) {
                        SetCapture(hwnd);
                    } else if key_bits & 0x0073 == 0 && GetCapture() == hwnd {
                        let _ = ReleaseCapture();
                    }
                }
                _ => return false,
            }
            let _ = self.input.SendMouseInput(
                COREWEBVIEW2_MOUSE_EVENT_KIND(message as i32),
                COREWEBVIEW2_MOUSE_EVENT_VIRTUAL_KEYS(i32::from(key_bits)),
                data,
                point,
            );
        }
        true
    }

    fn track_mouse(&self, hwnd: HWND) {
        if self.tracking_mouse.get() {
            return;
        }
        let mut track = TRACKMOUSEEVENT {
            cbSize: size_of::<TRACKMOUSEEVENT>() as u32,
            dwFlags: TME_LEAVE,
            hwndTrack: hwnd,
            dwHoverTime: 0,
        };
        // SAFETY: TrackMouseEvent copies the initialized configuration synchronously.
        self.tracking_mouse
            .set(unsafe { TrackMouseEvent(&mut track) }.is_ok());
    }
}

impl Drop for Composition {
    fn drop(&mut self) {
        // SAFETY: Destruction stays on the controller's STA, before the window owner exits.
        unsafe {
            let _ = self.input.remove_CursorChanged(self.cursor_event);
            let _ = self.input.SetRootVisualTarget(None::<&IUnknown>);
            let _ = self.controller.Close();
        }
    }
}

fn extent(bounds: RECT) -> (i32, i32) {
    (bounds.right - bounds.left, bounds.bottom - bounds.top)
}

pub fn signed_point(value: LPARAM) -> POINT {
    POINT {
        x: value.0 as i16 as i32,
        y: (value.0 >> 16) as i16 as i32,
    }
}
