mod actions;
mod protection;
mod snapshot;
mod virtual_desktop;

use crate::guard::Operation;
use ai_win_driver_kit::{DriverFailure, DriverRefusalCode as Code};
use protection::native_password;
use windows::Win32::{
    Foundation::{HWND, POINT},
    System::{
        Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
        WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
    },
    UI::{
        Accessibility::{CUIAutomation8, IUIAutomation2, IUIAutomationElement},
        Shell::IVirtualDesktopManager,
        WindowsAndMessaging::{GA_ROOT, GUITHREADINFO, GetAncestor, GetGUIThreadInfo, IsIconic},
    },
};

pub(crate) struct Apartment;

impl Apartment {
    pub(crate) fn initialize() -> Option<Self> {
        // SAFETY: Called on the dedicated driver worker. Both successful HRESULTs require
        // RoUninitialize when their interfaces have been dropped.
        unsafe { RoInitialize(RO_INIT_MULTITHREADED).ok()? };
        Some(Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: Apartment is dropped on its own thread, after the owned interfaces.
        unsafe { RoUninitialize() };
    }
}

pub(crate) struct Uia {
    pub(super) automation: IUIAutomation2,
    pub(crate) desktop: Option<IVirtualDesktopManager>,
    pub(super) snapshot: Vec<IUIAutomationElement>,
    pub(super) snapshot_id: String,
    pub(super) snapshot_number: u64,
    pub(super) snapshot_focus: Option<usize>,
}

impl Uia {
    pub(crate) fn new() -> Option<Self> {
        // SAFETY: Apartment::initialize has succeeded on this thread. Set bounded cross-process
        // call time before accepting a request from the shell.
        unsafe {
            let automation: IUIAutomation2 =
                CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER).ok()?;
            automation.SetConnectionTimeout(250).ok()?;
            automation.SetTransactionTimeout(900).ok()?;
            Some(Self {
                automation,
                desktop: virtual_desktop::manager(),
                snapshot: Vec::new(),
                snapshot_id: String::new(),
                snapshot_number: 0,
                snapshot_focus: None,
            })
        }
    }

    pub(crate) fn placement(&self, hwnd: HWND) -> ai_win_driver_kit::DriverWindowPlacement {
        let active = virtual_desktop::on_active(self.desktop.as_ref(), hwnd);
        // SAFETY: IsIconic is a state query and does not change placement.
        let minimized = unsafe { IsIconic(hwnd).as_bool() };
        ai_win_driver_kit::DriverWindowPlacement {
            minimized,
            on_active_space: active.unwrap_or(true),
            full_screen: false,
            space_known: Some(active.is_some()),
        }
    }

    pub(crate) fn visible_desktop(&self, operation: &Operation<'_>) -> Result<(), DriverFailure> {
        let active = virtual_desktop::on_active(self.desktop.as_ref(), operation.target.hwnd);
        match active {
            Some(true) => Ok(()),
            Some(false) => Err(DriverFailure::new(
                Code::OffSpace,
                "The granted window is on another virtual desktop",
            )),
            None => Err(DriverFailure::new(
                Code::CapabilityUnavailable,
                "The active virtual desktop could not be verified",
            )),
        }
    }

    pub(crate) fn require_unprotected_focus(&self) -> Result<(), DriverFailure> {
        // SAFETY: The only queried property is IsPassword. A provider failure stops dispatch.
        let focus = unsafe { self.automation.GetFocusedElement() };
        let focus = focus.map_err(|_| {
            DriverFailure::new(Code::SecureInput, "Could not verify the focused element")
        })?;
        require_unprotected(&focus)
    }

    pub(crate) fn require_target_focus(
        &self,
        operation: &Operation<'_>,
        compare_observed: bool,
    ) -> Result<(), DriverFailure> {
        let denied = || {
            DriverFailure::new(
                Code::SecureInput,
                "Could not verify keyboard focus in the selected window",
            )
        };
        let focus_hwnd = |state: &mut GUITHREADINFO| {
            // SAFETY: The state is initialized with the required size and remains local.
            unsafe { GetGUIThreadInfo(0, state) }.map_err(|_| denied())?;
            // SAFETY: Observes the root of the native focus HWND without sending input.
            let root = unsafe { GetAncestor(state.hwndFocus, GA_ROOT) };
            if state.hwndActive != operation.target.hwnd || root != operation.target.hwnd {
                return Err(denied());
            }
            Ok(state.hwndFocus)
        };
        let mut state = GUITHREADINFO {
            cbSize: size_of::<GUITHREADINFO>() as u32,
            ..Default::default()
        };
        let before = focus_hwnd(&mut state)?;
        // SAFETY: All UIA interfaces stay in their apartment. The exact observed UIA element
        // must hold focus for each text packet, even when two elements share one native HWND.
        unsafe {
            let focus = self.automation.GetFocusedElement().map_err(|_| denied())?;
            if focus.CurrentProcessId().ok() != Some(operation.target.wire.pid as i32) {
                return Err(denied());
            }
            require_unprotected(&focus)?;
            if compare_observed {
                let observed = self
                    .snapshot_focus
                    .and_then(|index| self.snapshot.get(index))
                    .ok_or_else(|| {
                        DriverFailure::new(
                            Code::StaleElement,
                            "No observed element held keyboard focus",
                        )
                    })?;
                if !self
                    .automation
                    .CompareElements(observed, &focus)
                    .map_err(|_| denied())?
                    .as_bool()
                {
                    return Err(DriverFailure::new(
                        Code::StaleElement,
                        "Keyboard focus moved away from the observed element",
                    ));
                }
            }
        }
        if focus_hwnd(&mut state)? != before {
            return Err(denied());
        }
        Ok(())
    }

    pub(crate) fn require_unprotected_point(
        &self,
        point: POINT,
        pid: u32,
    ) -> Result<(), DriverFailure> {
        // SAFETY: These queries inspect one hit-tested UIA element without retrieving its content.
        let element = unsafe { self.automation.ElementFromPoint(point) }.map_err(|_| {
            DriverFailure::new(Code::SecureInput, "Could not verify the input destination")
        })?;
        // SAFETY: The element belongs to this apartment.
        if unsafe { element.CurrentProcessId().ok() } != i32::try_from(pid).ok() {
            return Err(DriverFailure::new(
                Code::SecureInput,
                "The input destination crossed the granted process boundary",
            ));
        }
        require_unprotected(&element)
    }
}

pub(super) fn require_unprotected(element: &IUIAutomationElement) -> Result<(), DriverFailure> {
    // SAFETY: Read only protection metadata from the current element, independently checking
    // the Win32 password style when the provider exposes a native control.
    match unsafe {
        (
            element.CurrentIsPassword(),
            element.CurrentNativeWindowHandle(),
        )
    } {
        (Ok(password), Ok(hwnd)) if !password.as_bool() && !native_password(hwnd) => Ok(()),
        _ => Err(DriverFailure::new(
            Code::SecureInput,
            "Input is blocked for protected elements",
        )),
    }
}

pub(super) fn unavailable() -> DriverFailure {
    DriverFailure::new(
        Code::CapabilityUnavailable,
        "Windows accessibility provider did not respond",
    )
}
