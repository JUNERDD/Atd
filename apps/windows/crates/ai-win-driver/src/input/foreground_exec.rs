use super::send_input as events;
use crate::{
    guard::{Operation, require_quiet},
    uia::Uia,
};
use ai_win_driver_kit::{
    DriverFailure, DriverFrontmostCheck, DriverPrimitive, DriverRefusalCode as Code,
};
use windows::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::Gdi::ScreenToClient,
    UI::{
        Input::KeyboardAndMouse::*,
        WindowsAndMessaging::{
            GA_ROOT, GetAncestor, GetClientRect, GetCursorPos, GetForegroundWindow,
            GetWindowThreadProcessId, IsWindow, SetForegroundWindow, WindowFromPoint,
        },
    },
};

type Result<T> = std::result::Result<T, DriverFailure>;

pub(crate) fn perform(
    uia: &Uia,
    operation: &Operation<'_>,
    primitive: &DriverPrimitive,
) -> Result<(bool, DriverFrontmostCheck)> {
    require_quiet()?;
    operation.check()?;
    uia.visible_desktop(operation)?;
    uia.require_unprotected_focus()?;
    if !events::modifiers_clear() {
        return Err(DriverFailure::new(
            Code::UserTyping,
            "An input modifier or mouse button is held",
        ));
    }
    let target = operation.target.hwnd;
    // SAFETY: We only query the current foreground, and then request activation through the
    // regular OS policy. We do not attach input queues or force the OS to switch windows.
    let previous = unsafe { GetForegroundWindow() };
    let previous_pid = window_pid(previous);
    operation.check()?;
    if previous != target {
        // SAFETY: Target is the validated interactive top-level window for this grant.
        if !unsafe { SetForegroundWindow(target).as_bool() } {
            return Err(DriverFailure::new(
                Code::NoRoute,
                "Windows declined to activate the granted window",
            ));
        }
    }
    let action = Action { operation, uia };
    let result = action.run(primitive);
    if previous != target
        && previous_pid.is_some()
        && action.check().is_ok()
        && window_pid(previous) == previous_pid
    {
        // SAFETY: Only return to the original still-valid window, while the agent's target
        // still owns the foreground and no user activity or secure transition has occurred.
        let _ = unsafe { SetForegroundWindow(previous) };
    }
    // SAFETY: Observation only.
    let after = window_pid(unsafe { GetForegroundWindow() });
    Ok((
        result?,
        DriverFrontmostCheck {
            frontmost_pid_before: previous_pid,
            frontmost_pid_after: after,
            target_raised: previous != target,
        },
    ))
}

struct Action<'a, 'operation> {
    operation: &'a Operation<'operation>,
    uia: &'a Uia,
}

impl Action<'_, '_> {
    fn check(&self) -> Result<()> {
        self.operation.check()?;
        // SAFETY: Observation only. Exact HWND, not just process, must still be active.
        if unsafe { GetForegroundWindow() } != self.operation.target.hwnd {
            return Err(DriverFailure::new(
                Code::NoRoute,
                "The granted window no longer owns foreground input",
            ));
        }
        Ok(())
    }

    fn point(&self, point: POINT) -> Result<()> {
        self.check()?;
        let target = self.operation.target.hwnd;
        // SAFETY: Hit-test and client rectangle queries use local writable storage. The actual
        // top-level hit must be the granted window; titlebars and overlapping windows are refused.
        unsafe {
            let mut client = point;
            let mut rect = RECT::default();
            if GetAncestor(WindowFromPoint(point), GA_ROOT) != target
                || !ScreenToClient(target, &mut client).as_bool()
                || GetClientRect(target, &mut rect).is_err()
                || !(rect.left..rect.right).contains(&client.x)
                || !(rect.top..rect.bottom).contains(&client.y)
            {
                return Err(DriverFailure::new(
                    Code::NoRoute,
                    "Pointer point is outside the visible granted client area",
                ));
            }
        }
        self.uia
            .require_unprotected_point(point, self.operation.target.wire.pid)
    }

    fn current_pointer(&self, point: POINT) -> Result<()> {
        self.point(point)?;
        let mut cursor = POINT::default();
        // SAFETY: The read writes the current physical point into a local initialized structure.
        if unsafe { GetCursorPos(&mut cursor).is_err() } || cursor != point {
            return Err(DriverFailure::new(
                Code::NoRoute,
                "The pointer no longer matches the granted location",
            ));
        }
        Ok(())
    }

    fn move_pointer(&self, point: POINT) -> Result<()> {
        self.point(point)?;
        let movement = events::move_cursor(point)?;
        self.check()?;
        if events::send(&[movement]) != 1 {
            return Err(dispatch_denied(false));
        }
        self.current_pointer(point)
            .map_err(|error| error.dispatched(true))
    }

    fn run(&self, primitive: &DriverPrimitive) -> Result<bool> {
        self.check()?;
        match primitive {
            DriverPrimitive::Pointer { point, click_count } if (1..=2).contains(click_count) => {
                let point = events::point(*point)?;
                self.move_pointer(point)?;
                for _ in 0..*click_count {
                    self.current_pointer(point)
                        .map_err(|error| error.dispatched(true))?;
                    self.button().map_err(|error| error.dispatched(true))?;
                }
                Ok(true)
            }
            DriverPrimitive::Scroll {
                point,
                delta_x,
                delta_y,
                pixels: false,
            } => {
                let point = events::point(*point)?;
                let mut inputs = Vec::with_capacity(2);
                for (delta, flag) in [
                    (*delta_x, MOUSEEVENTF_HWHEEL),
                    (-*delta_y, MOUSEEVENTF_WHEEL),
                ] {
                    if !(-960.0..=960.0).contains(&delta) {
                        return Err(DriverFailure::new(
                            Code::BadRequest,
                            "Scroll amount is out of range",
                        ));
                    }
                    let delta = delta.round() as i32;
                    if delta != 0 {
                        inputs.push(events::mouse(flag, 0, 0, delta));
                    }
                }
                if inputs.is_empty() {
                    return Ok(false);
                }
                self.move_pointer(point)?;
                self.current_pointer(point)
                    .map_err(|error| error.dispatched(true))?;
                self.check().map_err(|error| error.dispatched(true))?;
                if events::send(&inputs) != inputs.len() {
                    return Err(dispatch_denied(true));
                }
                self.check().map_err(|error| error.dispatched(true))?;
                Ok(true)
            }
            DriverPrimitive::Keys { chord } => {
                let keys = events::chord(chord)?;
                let inputs = events::key_events(&keys);
                self.uia.require_target_focus(self.operation, false)?;
                self.check()?;
                let count = events::send(&inputs);
                if count != inputs.len() {
                    events::release_partial_keys(&keys, count);
                    return Err(dispatch_denied(count != 0));
                }
                self.check().map_err(|error| error.dispatched(true))?;
                Ok(true)
            }
            DriverPrimitive::Text { text } => self.text(text),
            DriverPrimitive::Drag { .. } => Err(DriverFailure::new(
                Code::DragAndDrop,
                "Windows drag may hand input to a different window",
            )),
            _ => Err(DriverFailure::new(
                Code::NoRoute,
                "The requested foreground operation is unavailable",
            )),
        }
    }

    fn button(&self) -> Result<()> {
        let down = events::mouse(MOUSEEVENTF_LEFTDOWN, 0, 0, 0);
        let up = events::mouse(MOUSEEVENTF_LEFTUP, 0, 0, 0);
        self.check()?;
        let count = events::send(&[down, up]);
        if count == 1 {
            // Release a held synthetic button even if the attempted click was interrupted.
            events::send(&[up]);
        }
        if count != 2 {
            return Err(dispatch_denied(count != 0));
        }
        self.check().map_err(|error| error.dispatched(true))
    }

    fn text(&self, text: &str) -> Result<bool> {
        if text.len() > 4096 || text.chars().any(char::is_control) {
            return Err(DriverFailure::new(
                Code::BadRequest,
                "Scoped keyboard text contains controls or exceeds the length limit",
            ));
        }
        for (index, ch) in text.chars().enumerate() {
            self.uia
                .require_target_focus(self.operation, true)
                .map_err(|error| error.dispatched(index != 0))?;
            self.check().map_err(|error| error.dispatched(index != 0))?;
            let mut buffer = [0_u16; 2];
            let inputs: Vec<_> = ch
                .encode_utf16(&mut buffer)
                .iter()
                .flat_map(|&unit| {
                    [
                        events::text_unit(true, unit),
                        events::text_unit(false, unit),
                    ]
                })
                .collect();
            let count = events::send(&inputs);
            if count != inputs.len() {
                if count % 2 == 1 {
                    events::send(&[inputs[count]]);
                }
                return Err(dispatch_denied(index != 0 || count != 0));
            }
        }
        let dispatched = !text.is_empty();
        self.check().map_err(|error| error.dispatched(dispatched))?;
        Ok(dispatched)
    }
}

pub(super) fn window_pid(hwnd: HWND) -> Option<u32> {
    let mut pid = 0;
    // SAFETY: The calls validate the HWND and write into the local process ID.
    if unsafe {
        IsWindow(Some(hwnd)).as_bool() && GetWindowThreadProcessId(hwnd, Some(&mut pid)) != 0
    } {
        Some(pid)
    } else {
        None
    }
}

fn dispatch_denied(dispatched: bool) -> DriverFailure {
    DriverFailure::new(
        Code::SecureInput,
        "Windows did not deliver all requested input",
    )
    .dispatched(dispatched)
}
