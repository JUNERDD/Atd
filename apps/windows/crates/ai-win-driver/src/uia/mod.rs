mod actions;
mod pointer;
mod protection;
mod snapshot;
mod virtual_desktop;

use crate::guard::Operation;
use ai_win_driver_kit::{DriverFailure, DriverRefusalCode as Code};
pub(crate) use pointer::PointerBinding;
use protection::{native_input_blocked, unprotected_owner};
use windows::Win32::{
    Foundation::HWND,
    System::{
        Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
        WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
    },
    UI::{
        Accessibility::{
            CUIAutomation8, IUIAutomation2, IUIAutomationElement, IUIAutomationWindowPattern,
            UIA_WindowPatternId, WindowVisualState_Minimized,
        },
        Shell::IVirtualDesktopManager,
        WindowsAndMessaging::{
            GA_ROOT, GUITHREADINFO, GetAncestor, GetForegroundWindow, GetGUIThreadInfo,
            GetWindowThreadProcessId, IsIconic,
        },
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
        // SAFETY: Read only the OS/window provider visual state. The pointer stays in this
        // COM apartment and never changes window placement.
        let minimized = unsafe {
            IsIconic(hwnd).as_bool()
                || self
                    .automation
                    .ElementFromHandle(hwnd)
                    .and_then(|element| {
                        element
                            .GetCurrentPatternAs::<IUIAutomationWindowPattern>(UIA_WindowPatternId)
                    })
                    .and_then(|pattern| pattern.CurrentWindowVisualState())
                    .ok()
                    == Some(WindowVisualState_Minimized)
        };
        ai_win_driver_kit::DriverWindowPlacement {
            minimized,
            on_active_space: active.unwrap_or(true),
            full_screen: virtual_desktop::is_full_screen(hwnd),
            space_known: Some(active.is_some()),
        }
    }

    pub(crate) fn require_unprotected_focus(&self) -> Result<(), DriverFailure> {
        let denied = || {
            DriverFailure::new(
                Code::SecureInput,
                "Could not verify the focused element and its ancestors",
            )
        };
        // SAFETY: Only read focus, native ownership and protection metadata. Background UIA
        // work may target a different window, but never proceeds through unknown global focus.
        unsafe {
            let window = GetForegroundWindow();
            let mut pid = 0;
            if GetWindowThreadProcessId(window, Some(&mut pid)) == 0 {
                return Err(denied());
            }
            let focus = self.automation.GetFocusedElement().map_err(|_| denied())?;
            let path = self.unprotected_path(window, pid, &focus, Code::SecureInput)?;
            let current = self.automation.GetFocusedElement().map_err(|_| denied())?;
            let verified = self.unprotected_path(window, pid, &current, Code::SecureInput)?;
            self.require_unchanged_path(&path, &verified)?;
            if GetForegroundWindow() != window {
                return Err(denied());
            }
        }
        Ok(())
    }

    pub(crate) fn observed_focus(&self) -> Result<&IUIAutomationElement, DriverFailure> {
        self.snapshot_focus
            .and_then(|index| self.snapshot.get(index))
            .ok_or_else(|| {
                DriverFailure::new(
                    Code::StaleElement,
                    "No observed element held keyboard focus",
                )
            })
    }

    pub(crate) fn require_target_focus(
        &self,
        operation: &Operation<'_>,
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
        // must hold focus for each keyboard packet, even when two elements share one native HWND.
        unsafe {
            let focus = self.automation.GetFocusedElement().map_err(|_| denied())?;
            if focus.CurrentProcessId().ok() != Some(operation.target.wire.pid as i32) {
                return Err(denied());
            }
            if native_input_blocked(before) {
                return Err(denied());
            }
            let path = self.unprotected_path(
                operation.target.hwnd,
                operation.target.wire.pid,
                &focus,
                Code::SecureInput,
            )?;
            let observed = self.observed_focus()?;
            let refreshed = self.automation.GetFocusedElement().map_err(|_| denied())?;
            let verified = self.unprotected_path(
                operation.target.hwnd,
                operation.target.wire.pid,
                &refreshed,
                Code::SecureInput,
            )?;
            self.require_unchanged_path(&path, &verified)?;
            if !self
                .automation
                .CompareElements(&focus, &refreshed)
                .map_err(|_| denied())?
                .as_bool()
                || !self
                    .automation
                    .CompareElements(observed, &refreshed)
                    .map_err(|_| denied())?
                    .as_bool()
            {
                return Err(DriverFailure::new(
                    Code::StaleElement,
                    "Keyboard focus moved away from the observed element",
                ));
            }
        }
        if focus_hwnd(&mut state)? != before {
            return Err(denied());
        }
        Ok(())
    }
}

pub(super) fn require_unprotected(element: &IUIAutomationElement) -> Result<(), DriverFailure> {
    unprotected_owner(element).map(|_| ())
}

pub(super) fn unavailable() -> DriverFailure {
    DriverFailure::new(
        Code::CapabilityUnavailable,
        "Windows accessibility provider did not respond",
    )
}
