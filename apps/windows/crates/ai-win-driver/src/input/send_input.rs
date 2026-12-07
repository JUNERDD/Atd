use crate::guard::SYNTHETIC_TAG;
use ai_win_driver_kit::{DriverFailure, DriverPoint, DriverRefusalCode as Code};
use windows::Win32::{
    Foundation::POINT,
    UI::{
        Input::KeyboardAndMouse::*,
        WindowsAndMessaging::{
            GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
            SM_YVIRTUALSCREEN,
        },
    },
};

pub(super) fn point(source: DriverPoint) -> Result<POINT, DriverFailure> {
    let (x, y) = (source.x.round(), source.y.round());
    let contains = |value: f64| (f64::from(i32::MIN)..=f64::from(i32::MAX)).contains(&value);
    if !contains(x) || !contains(y) {
        return Err(DriverFailure::new(
            Code::BadRequest,
            "Pointer coordinates are out of range",
        ));
    }
    Ok(POINT {
        x: x as i32,
        y: y as i32,
    })
}

pub(super) fn send(input: &[INPUT]) -> usize {
    // SAFETY: The slice contains fully initialized INPUT structures with the correct union tags.
    unsafe { SendInput(input, size_of::<INPUT>() as i32) as usize }
}

pub(super) fn move_cursor(point: POINT) -> Result<INPUT, DriverFailure> {
    // SAFETY: Queries the physical virtual screen rectangle; does not send input.
    let (left, top, width, height) = unsafe {
        (
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN),
            GetSystemMetrics(SM_CYVIRTUALSCREEN),
        )
    };
    let normalize = |position: i32, origin: i32, extent: i32| {
        let value = i64::from(position) - i64::from(origin);
        (0..i64::from(extent))
            .contains(&value)
            .then(|| ((value * 65_536 + 65_536 / 2) / i64::from(extent)).min(65_535) as i32)
    };
    let unavailable =
        || DriverFailure::new(Code::NoRoute, "Pointer point is outside the virtual screen");
    let x = normalize(point.x, left, width).ok_or_else(unavailable)?;
    let y = normalize(point.y, top, height).ok_or_else(unavailable)?;
    Ok(mouse(
        MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
        x,
        y,
        0,
    ))
}

pub(super) fn mouse(flags: MOUSE_EVENT_FLAGS, dx: i32, dy: i32, data: i32) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: data as u32,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: SYNTHETIC_TAG,
            },
        },
    }
}

pub(super) fn text_unit(down: bool, unit: u16) -> INPUT {
    keyboard(VIRTUAL_KEY(0), unit, KEYEVENTF_UNICODE, down)
}

fn key(down: bool, vk: VIRTUAL_KEY) -> INPUT {
    let extended = match vk {
        VK_LEFT | VK_RIGHT | VK_UP | VK_DOWN | VK_HOME | VK_END | VK_PRIOR | VK_NEXT
        | VK_DELETE => KEYEVENTF_EXTENDEDKEY,
        _ => KEYBD_EVENT_FLAGS(0),
    };
    keyboard(vk, 0, extended, down)
}

fn keyboard(vk: VIRTUAL_KEY, scan: u16, flags: KEYBD_EVENT_FLAGS, down: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: scan,
                dwFlags: if down { flags } else { flags | KEYEVENTF_KEYUP },
                time: 0,
                dwExtraInfo: SYNTHETIC_TAG,
            },
        },
    }
}

pub(super) fn chord(source: &str) -> Result<Vec<VIRTUAL_KEY>, DriverFailure> {
    let unavailable = || {
        DriverFailure::new(
            Code::KeyUnavailable,
            "The key combination is unavailable for scoped Windows input",
        )
    };
    if source.len() > 32 {
        return Err(unavailable());
    }
    let mut parts = source.rsplit('+');
    let name = parts.next().ok_or_else(unavailable)?;
    let mut modifiers = Vec::new();
    for part in parts {
        let modifier = match part {
            "shift" => VK_SHIFT,
            "ctrl"
                if matches!(
                    name,
                    "a" | "left" | "right" | "home" | "end" | "backspace" | "delete"
                ) =>
            {
                VK_CONTROL
            }
            _ => return Err(unavailable()),
        };
        if modifiers.contains(&modifier) {
            return Err(unavailable());
        }
        modifiers.push(modifier);
    }
    let main = match name {
        "return" | "enter" => VK_RETURN,
        "tab" => VK_TAB,
        "space" => VK_SPACE,
        "backspace" => VK_BACK,
        "delete" => VK_DELETE,
        "up" => VK_UP,
        "down" => VK_DOWN,
        "left" => VK_LEFT,
        "right" => VK_RIGHT,
        "home" => VK_HOME,
        "end" => VK_END,
        "pageup" => VK_PRIOR,
        "pagedown" => VK_NEXT,
        name if name.len() == 1 && name.as_bytes()[0].is_ascii_alphanumeric() => {
            VIRTUAL_KEY(u16::from(name.as_bytes()[0].to_ascii_uppercase()))
        }
        _ => return Err(unavailable()),
    };
    modifiers.push(main);
    Ok(modifiers)
}

pub(super) fn key_events(keys: &[VIRTUAL_KEY]) -> Vec<INPUT> {
    keys.iter()
        .map(|&vk| key(true, vk))
        .chain(keys.iter().rev().map(|&vk| key(false, vk)))
        .collect()
}

pub(super) fn release_partial_keys(keys: &[VIRTUAL_KEY], inserted: usize) {
    let held = if inserted <= keys.len() {
        inserted
    } else {
        keys.len() * 2 - inserted
    };
    for &vk in keys[..held].iter().rev() {
        send(&[key(false, vk)]);
    }
}

pub(super) fn modifiers_clear() -> bool {
    [
        VK_SHIFT, VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN, VK_LBUTTON, VK_RBUTTON, VK_MBUTTON,
    ]
    .into_iter()
    // SAFETY: Only reads the current pressed bit of these physical/injected virtual keys.
    .all(|vk| unsafe { GetAsyncKeyState(i32::from(vk.0)) >= 0 })
}
