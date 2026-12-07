use super::{
    edge::{Destination, Edge, cursor_position},
    evidence::may_have_dispatched,
    restoration::PreviousWindow,
    send_input as events,
};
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
    Foundation::{HWND, POINT},
    UI::{
        Input::KeyboardAndMouse::*,
        WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId, IsWindow},
    },
};

type Result<T> = std::result::Result<T, DriverFailure>;

pub(crate) fn perform(
    uia: &Uia,
    operation: &Operation<'_>,
    primitive: &DriverPrimitive,
) -> Result<(bool, DriverFrontmostCheck, Option<DriverKeyScopeReport>)> {
    let before = foreground();
    let watch = operation.cancellation.watch_foreground(before.0);
    let previous = PreviousWindow::capture(before.0).ok_or_else(|| {
        DriverFailure::new(
            Code::NoRoute,
            "The previous foreground window could not be held for restoration",
        )
    })?;
    let primitive = Prepared::new(primitive, uia)?;
    let _input_watch = uia.watch_input(operation)?;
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
    let prior = if before.0 != target {
        previous.activate(operation, &watch)?;
        Some(previous)
    } else {
        operation.check()?;
        previous.verify_foreground(operation)?;
        None
    };
    let action = Action {
        operation,
        uia,
        entered: Cell::new(foreground().0 == target),
        pointer_moved: Cell::new(false),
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
    let frontmost = report_foreground(
        before,
        foreground(),
        target,
        before.0 != target && action.entered.get(),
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
                pointer_moved: action.pointer_moved.get().then_some(true),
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
    pointer_moved: Cell<bool>,
}

impl Action<'_, '_> {
    fn keyboard(&self) -> Result<Edge> {
        Edge::prepare(self.operation, Destination::Keyboard, |native, _| {
            self.uia.require_target_focus(self.operation, native)
        })
    }

    fn pointer(&self, binding: &PointerBinding<'_>, point: POINT, cursor: bool) -> Result<Edge> {
        Edge::prepare(
            self.operation,
            Destination::Pointer { point, cursor },
            |native, focused| {
                let focused = focused.ok_or_else(|| {
                    DriverFailure::new(
                        Code::SecureInput,
                        "Could not verify focus during pointer input",
                    )
                })?;
                self.uia
                    .require_pointer_match(binding, point, self.operation, native)?;
                self.uia.require_native_focus(self.operation, focused, None)
            },
        )
    }

    fn move_pointer(&self, binding: &PointerBinding<'_>, point: POINT) -> Result<()> {
        let edge = self.pointer(binding, point, false)?;
        let movement = events::move_cursor(point)?;
        let initial = cursor_position()?;
        edge.check(self.operation)?;
        if events::send(&[movement]) != 1 {
            return Err(dispatch_denied(false));
        }
        self.pointer_moved
            .set(initial != point && cursor_position().is_ok_and(|actual| actual == point));
        Ok(())
    }

    fn run(&self, primitive: Prepared<'_>) -> Result<bool> {
        if foreground().0 == self.operation.target.hwnd {
            self.entered.set(true);
        }
        match primitive {
            Prepared::Pointer(point, click_count, binding) => {
                self.move_pointer(&binding, point)?;
                for earlier_clicks in 0..click_count {
                    self.button(&binding, point).map_err(|error| {
                        let dispatched = may_have_dispatched(
                            earlier_clicks != 0,
                            usize::from(error.may_have_dispatched),
                        );
                        error.dispatched(dispatched)
                    })?;
                }
                Ok(true)
            }
            Prepared::Keys(keys) => {
                let inputs = events::key_events(&keys);
                self.keyboard()?.check(self.operation)?;
                let count = events::send(&inputs);
                if count != inputs.len() {
                    events::release_partial_keys(&keys, count);
                    return Err(dispatch_denied(count != 0));
                }
                Ok(true)
            }
            Prepared::Text(text) => self.text(text),
        }
    }

    fn button(&self, binding: &PointerBinding<'_>, point: POINT) -> Result<()> {
        let down = events::mouse(MOUSEEVENTF_LEFTDOWN, 0, 0, 0);
        let up = events::mouse(MOUSEEVENTF_LEFTUP, 0, 0, 0);
        self.pointer(binding, point, true)?.check(self.operation)?;
        let count = events::send(&[down, up]);
        if count == 1 {
            // Release a held synthetic button even if the attempted click was interrupted.
            events::send(&[up]);
        }
        if count != 2 {
            return Err(dispatch_denied(count != 0));
        }
        Ok(())
    }

    fn text(&self, text: &str) -> Result<bool> {
        let mut edge = self.keyboard()?;
        for (index, ch) in text.chars().enumerate() {
            if index > 0 {
                edge.refresh_keyboard(self.operation, |native, _| {
                    self.uia.require_target_focus(self.operation, native)
                })
                .map_err(|error| error.dispatched(true))?;
            }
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
            edge.check(self.operation)
                .map_err(|error| error.dispatched(index != 0))?;
            let count = events::send(&inputs);
            if count != inputs.len() {
                if count % 2 == 1 {
                    events::send(&[inputs[count]]);
                }
                return Err(dispatch_denied(may_have_dispatched(index != 0, count)));
            }
        }
        Ok(!text.is_empty())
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
