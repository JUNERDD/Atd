use super::{evidence::Evidence, send_input};
use crate::{
    guard::{Operation, Stop},
    uia::native_input_blocked,
};
use ai_win_driver_kit::{DriverFailure, DriverRefusalCode as Code, SECURE_DESKTOP_MESSAGE};
use std::time::Instant;
use windows::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::Gdi::ScreenToClient,
    UI::{
        Input::KeyboardAndMouse::IsWindowEnabled,
        WindowsAndMessaging::{
            GA_PARENT, GUITHREADINFO, GetAncestor, GetClientRect, GetCursorPos,
            GetForegroundWindow, GetGUIThreadInfo, GetWindowRect, GetWindowThreadProcessId,
            IsWindowVisible, RealGetWindowClassW, WindowFromPoint,
        },
    },
};

type Result<T> = std::result::Result<T, DriverFailure>;

pub(super) enum Destination {
    Keyboard,
    Pointer { point: POINT, cursor: bool },
}

pub(super) struct Edge {
    sample: Evidence,
    control: Control,
    pointer_focus: Option<Control>,
    destination: Destination,
}

impl Edge {
    pub(super) fn prepare(
        operation: &Operation<'_>,
        destination: Destination,
        verify_uia: impl FnOnce(HWND, Option<HWND>) -> Result<()>,
    ) -> Result<Self> {
        let sample = Evidence::new(operation.cancellation.input_generation(), Instant::now());
        operation.input_preflight()?;
        operation.check_lifetime()?;
        let root = operation.target.hwnd;
        let pid = operation.target.wire.pid;
        let owner = destination.current(root)?;
        let control = Control::read(owner, root, pid)?;
        let pointer_focus = if matches!(destination, Destination::Pointer { .. }) {
            // A pointer action cannot continue while a protected or virtual control owns focus.
            Some(Control::read(
                Destination::Keyboard.current(root)?,
                root,
                pid,
            )?)
        } else {
            None
        };
        verify_uia(owner, pointer_focus.as_ref().map(|focus| focus.hwnd))?;
        Ok(Self {
            sample,
            control,
            pointer_focus,
            destination,
        })
    }

    pub(super) fn refresh_keyboard(
        &mut self,
        operation: &Operation<'_>,
        verify_uia: impl FnOnce(HWND, Option<HWND>) -> Result<()>,
    ) -> Result<()> {
        if self.sample.fresh(Instant::now()) {
            return Ok(());
        }
        let generation = || operation.cancellation.input_generation();
        if !self.sample.same_generation(generation()) {
            return Err(stale());
        }
        let next = Self::prepare(operation, Destination::Keyboard, verify_uia)?;
        if next.control != self.control || !self.sample.same_generation(generation()) {
            return Err(stale());
        }
        *self = next;
        Ok(())
    }

    pub(super) fn check(&self, operation: &Operation<'_>) -> Result<()> {
        operation.check_lifetime()?;
        if !operation.cancellation.can_restore() {
            operation.cancellation.stop(Stop::UserFocus);
            return Err(DriverFailure::new(
                Code::Cancelled,
                "The foreground changed during scoped input",
            ));
        }
        if !crate::screen_state::interactive_desktop() {
            operation.cancellation.stop(Stop::Secure);
            return Err(DriverFailure::new(
                Code::SecureInput,
                SECURE_DESKTOP_MESSAGE,
            ));
        }
        if !send_input::modifiers_clear() {
            return Err(DriverFailure::new(
                Code::UserTyping,
                "An input modifier or mouse button is held",
            ));
        }
        let root = operation.target.hwnd;
        let pid = operation.target.wire.pid;
        self.control.require_match(&self.destination, root, pid)?;
        if let Some(focus) = &self.pointer_focus {
            focus.require_match(&Destination::Keyboard, root, pid)?;
        }
        if !self
            .sample
            .current(operation.cancellation.input_generation(), Instant::now())
        {
            return Err(stale());
        }
        operation.cancellation.check()?;
        operation.request_cancel.check()
    }
}

impl Destination {
    fn current(&self, root: HWND) -> Result<HWND> {
        // SAFETY: Read only local Win32 window/focus data. No control messages or provider calls.
        unsafe {
            if GetForegroundWindow() != root {
                return Err(DriverFailure::new(
                    Code::NoRoute,
                    "The granted window no longer owns foreground input",
                ));
            }
            match *self {
                Self::Keyboard => {
                    let mut state = GUITHREADINFO {
                        cbSize: size_of::<GUITHREADINFO>() as u32,
                        ..Default::default()
                    };
                    GetGUIThreadInfo(0, &mut state).map_err(|_| stale())?;
                    if state.hwndActive != root || state.hwndFocus.is_invalid() {
                        return Err(stale());
                    }
                    Ok(state.hwndFocus)
                }
                Self::Pointer { point, cursor } => {
                    let mut client = point;
                    let mut rect = RECT::default();
                    if !ScreenToClient(root, &mut client).as_bool()
                        || GetClientRect(root, &mut rect).is_err()
                        || !(rect.left..rect.right).contains(&client.x)
                        || !(rect.top..rect.bottom).contains(&client.y)
                        || (cursor && cursor_position()? != point)
                    {
                        return Err(stale());
                    }
                    Ok(WindowFromPoint(point))
                }
            }
        }
    }
}

#[derive(PartialEq)]
struct Control {
    hwnd: HWND,
    thread: u32,
    rect: RECT,
    ancestors: Vec<HWND>,
}

impl Control {
    fn require_match(&self, destination: &Destination, root: HWND, pid: u32) -> Result<()> {
        let owner = destination.current(root)?;
        if owner != self.hwnd || Self::read(owner, root, pid)? != *self {
            return Err(stale());
        }
        Ok(())
    }

    fn read(hwnd: HWND, root: HWND, expected_pid: u32) -> Result<Self> {
        if hwnd.is_invalid() || hwnd == root {
            return Err(stale());
        }
        let mut class = [0_u16; 32];
        let mut rect = RECT::default();
        // SAFETY: Inspect the native control through local metadata only. Standard Edit and
        // Button classes have a distinct HWND for each field/button. A virtual provider leaf
        // mapped to a generic host HWND cannot supply this proof.
        let thread = unsafe {
            let length = RealGetWindowClassW(hwnd, &mut class) as usize;
            let class = String::from_utf16_lossy(&class[..length]);
            if !(class.eq_ignore_ascii_case("edit") || class.eq_ignore_ascii_case("button"))
                || !IsWindowEnabled(hwnd).as_bool()
                || !IsWindowVisible(hwnd).as_bool()
                || GetWindowRect(hwnd, &mut rect).is_err()
            {
                return Err(stale());
            }
            GetWindowThreadProcessId(hwnd, None)
        };
        let ancestors = control_ancestry(hwnd, root, expected_pid)?;
        Ok(Self {
            hwnd,
            thread,
            rect,
            ancestors,
        })
    }
}

fn control_ancestry(mut hwnd: HWND, root: HWND, expected_pid: u32) -> Result<Vec<HWND>> {
    let mut path = Vec::new();
    // SAFETY: Follow only Win32 parent handles and read their process and protection metadata.
    unsafe {
        for _ in 0..64 {
            let mut pid = 0;
            if hwnd.is_invalid()
                || GetWindowThreadProcessId(hwnd, Some(&mut pid)) == 0
                || pid != expected_pid
                || !IsWindowEnabled(hwnd).as_bool()
            {
                return Err(stale());
            }
            if native_input_blocked(hwnd) {
                return Err(DriverFailure::new(
                    Code::SecureInput,
                    "A native input ancestor is protected or unknown",
                ));
            }
            path.push(hwnd);
            if hwnd == root {
                return Ok(path);
            }
            hwnd = GetAncestor(hwnd, GA_PARENT);
        }
    }
    Err(stale())
}

pub(super) fn cursor_position() -> Result<POINT> {
    let mut point = POINT::default();
    // SAFETY: Win32 initializes the local point on success.
    unsafe { GetCursorPos(&mut point) }.map_err(|_| stale())?;
    Ok(point)
}

fn stale() -> DriverFailure {
    DriverFailure::new(
        Code::StaleElement,
        "The observed native input control, layout or focus could not be verified",
    )
}

#[cfg(test)]
#[path = "edge_tests.rs"]
mod tests;
