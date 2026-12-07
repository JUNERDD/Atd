use super::{restoration::PreviousWindow, send_input as events};
use crate::{
    guard::{Operation, require_quiet},
    uia::{PointerBinding, Uia},
};
use ai_win_driver_kit::{
    DriverFailure, DriverForegroundFailure, DriverFrontmostCheck, DriverKeyScopeReport,
    DriverPrimitive, DriverRefusalCode as Code,
};
use std::cell::Cell;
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
) -> Result<(bool, DriverFrontmostCheck, Option<DriverKeyScopeReport>)> {
    let primitive = Prepared::new(primitive, uia)?;
    require_quiet(operation.cancellation)?;
    operation.check()?;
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
    let before = (previous, window_pid(previous));
    operation.check()?;
    let prior = if previous != target {
        operation.cancellation.watch_previous(previous);
        let prior = PreviousWindow::capture(previous);
        if !previous.is_invalid() && prior.is_none() {
            operation.cancellation.watch_previous(HWND::default());
            return Err(DriverFailure::new(
                Code::NoRoute,
                "The previous foreground window could not be held for restoration",
            ));
        }
        if let Err(error) = operation.check() {
            operation.cancellation.watch_previous(HWND::default());
            return Err(error);
        }
        // SAFETY: Target is the validated interactive top-level window for this grant.
        if !unsafe { SetForegroundWindow(target).as_bool() } {
            operation.cancellation.watch_previous(HWND::default());
            return Err(DriverFailure::new(
                Code::NoRoute,
                "Windows declined to activate the granted window",
            ));
        }
        prior
    } else {
        None
    };
    let action = Action {
        operation,
        uia,
        entered: Cell::new(foreground().0 == target),
    };
    let result = action.run(primitive);
    let restoration = prior.map(|previous| {
        let restored = previous.restore(operation);
        DriverKeyScopeReport {
            used: false,
            confirmed: false,
            returned: restored,
            user_window_restored: Some(restored),
        }
    });
    operation.cancellation.watch_previous(HWND::default());
    let frontmost = report_foreground(
        before,
        foreground(),
        target,
        previous != target && action.entered.get(),
    );
    result
        .and_then(|dispatched| {
            operation
                .check()
                .map_err(|error| error.dispatched(dispatched))
                .map(|_| dispatched)
        })
        .map(|dispatched| (dispatched, frontmost.clone(), restoration.clone()))
        .map_err(|mut error| {
            error.foreground = Some(DriverForegroundFailure {
                frontmost,
                user_window_restored: restoration.and_then(|entry| entry.user_window_restored),
            });
            error
        })
}

enum Prepared<'a> {
    Pointer(POINT, i64, PointerBinding<'a>),
    Keys(Vec<VIRTUAL_KEY>),
    Text(&'a str),
}

impl<'a> Prepared<'a> {
    fn new(primitive: &'a DriverPrimitive, uia: &'a Uia) -> Result<Self> {
        match primitive {
            DriverPrimitive::Pointer { point, click_count } if (1..=2).contains(click_count) => {
                Ok(Self::Pointer(
                    events::point(*point)?,
                    *click_count,
                    uia.bind_pointer(*point)?,
                ))
            }
            DriverPrimitive::Keys { chord } => {
                uia.observed_focus()?;
                Ok(Self::Keys(events::chord(chord)?))
            }
            DriverPrimitive::Text { text }
                if !text.is_empty()
                    && text.len() <= 4096
                    && !text.chars().any(char::is_control) =>
            {
                uia.observed_focus()?;
                Ok(Self::Text(text))
            }
            DriverPrimitive::Text { .. } | DriverPrimitive::Pointer { .. } => {
                Err(DriverFailure::new(
                    Code::BadRequest,
                    "The foreground action parameters are invalid",
                ))
            }
            _ => Err(DriverFailure::new(
                Code::NoRoute,
                "The requested foreground operation is unavailable",
            )),
        }
    }
}

struct Action<'a, 'operation> {
    operation: &'a Operation<'operation>,
    uia: &'a Uia,
    entered: Cell<bool>,
}

impl Action<'_, '_> {
    fn check(&self) -> Result<()> {
        self.operation.check()?;
        self.input_edge()
    }

    fn input_edge(&self) -> Result<()> {
        self.operation.check_input_edge()?;
        // SAFETY: Observation only. Exact HWND, not just process, must still be active.
        if unsafe { GetForegroundWindow() } != self.operation.target.hwnd {
            return Err(DriverFailure::new(
                Code::NoRoute,
                "The granted window no longer owns foreground input",
            ));
        }
        self.entered.set(true);
        Ok(())
    }

    fn point(&self, binding: &PointerBinding<'_>, point: POINT) -> Result<()> {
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
            .require_pointer_match(binding, point, self.operation)
    }

    fn current_pointer(&self, binding: &PointerBinding<'_>, point: POINT) -> Result<()> {
        self.point(binding, point)?;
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

    fn move_pointer(&self, binding: &PointerBinding<'_>, point: POINT) -> Result<()> {
        let movement = events::move_cursor(point)?;
        self.point(binding, point)?;
        self.input_edge()?;
        if events::send(&[movement]) != 1 {
            return Err(dispatch_denied(false));
        }
        Ok(())
    }

    fn run(&self, primitive: Prepared<'_>) -> Result<bool> {
        self.check()?;
        match primitive {
            Prepared::Pointer(point, click_count, binding) => {
                self.move_pointer(&binding, point)?;
                for _ in 0..click_count {
                    self.button(&binding, point)
                        .map_err(|error| error.dispatched(true))?;
                }
                Ok(true)
            }
            Prepared::Keys(keys) => {
                let inputs = events::key_events(&keys);
                self.check()?;
                self.uia.require_target_focus(self.operation)?;
                self.input_edge()?;
                let count = events::send(&inputs);
                if count != inputs.len() {
                    events::release_partial_keys(&keys, count);
                    return Err(dispatch_denied(count != 0));
                }
                self.check().map_err(|error| error.dispatched(true))?;
                Ok(true)
            }
            Prepared::Text(text) => self.text(text),
        }
    }

    fn button(&self, binding: &PointerBinding<'_>, point: POINT) -> Result<()> {
        let down = events::mouse(MOUSEEVENTF_LEFTDOWN, 0, 0, 0);
        let up = events::mouse(MOUSEEVENTF_LEFTUP, 0, 0, 0);
        self.current_pointer(binding, point)?;
        self.input_edge()?;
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
        for (index, ch) in text.chars().enumerate() {
            self.check().map_err(|error| error.dispatched(index != 0))?;
            self.uia
                .require_target_focus(self.operation)
                .map_err(|error| error.dispatched(index != 0))?;
            self.input_edge()
                .map_err(|error| error.dispatched(index != 0))?;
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

pub(crate) fn foreground() -> (HWND, Option<u32>) {
    // SAFETY: This only observes the native foreground HWND.
    let window = unsafe { GetForegroundWindow() };
    (window, window_pid(window))
}

pub(crate) fn report_foreground(
    (before, before_pid): (HWND, Option<u32>),
    (after, after_pid): (HWND, Option<u32>),
    target: HWND,
    explicitly_raised: bool,
) -> DriverFrontmostCheck {
    DriverFrontmostCheck {
        frontmost_pid_before: before_pid,
        frontmost_pid_after: after_pid,
        target_raised: explicitly_raised || (before != target && after == target),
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
