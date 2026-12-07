use super::{
    EditSnapshot, Failure, Identity, PressField, Request, position::Position, text::EditProfile,
};
use crate::capabilities::surfaces::selection::target::window_style;
use std::time::{Duration, Instant};
use windows::Win32::{
    Foundation::{HWND, LPARAM, WPARAM},
    UI::{
        Accessibility::IUIAutomationElement,
        Controls::{EM_GETLIMITTEXT, EM_GETSEL, EM_REPLACESEL},
        WindowsAndMessaging::{
            ES_LOWERCASE, ES_MULTILINE, ES_NUMBER, ES_OEMCONVERT, ES_PASSWORD, ES_READONLY,
            ES_UPPERCASE, GUITHREADINFO, GetClassNameW, GetGUIThreadInfo, GetWindowThreadProcessId,
            IsWindowUnicode, SMTO_ABORTIFHUNG, SMTO_BLOCK, SMTO_ERRORONEXIT, SendMessageTimeoutW,
            WM_GETTEXTLENGTH,
        },
    },
};

#[derive(Clone, Copy)]
pub(super) struct Edit(HWND);

impl Edit {
    pub fn capture(element: &IUIAutomationElement, request: &Request) -> Result<Self, Failure> {
        request.live()?;
        // SAFETY: The provider-supplied native HWND is an opaque identifier, not a pointer read.
        let hwnd =
            unsafe { element.CurrentNativeWindowHandle() }.map_err(|_| Failure::Unavailable)?;
        let edit = Self(hwnd);
        edit.writable(request)?;
        Ok(edit)
    }

    pub fn profile(self, request: &Request) -> Result<EditProfile, Failure> {
        let style = self.writable(request)?;
        let profile = read_profile(style, self.message(EM_GETLIMITTEXT, request)?)?;
        if self.writable(request)? != style {
            return Err(Failure::TargetChanged);
        }
        Ok(profile)
    }

    pub fn replace(
        self,
        request: &Request,
        profile: EditProfile,
        expected: Position,
        text: &str,
        press: Option<&PressField>,
    ) -> Result<(), Failure> {
        let payload: Vec<_> = text.encode_utf16().chain(std::iter::once(0)).collect();
        if self.profile(request)? != profile || self.position(request)? != expected {
            return Err(Failure::TargetChanged);
        }
        request.live()?;
        let budget = request.remaining().as_millis().min(220) as u32;
        if budget == 0 {
            return Err(Failure::Interrupted);
        }
        if let Some(press) = press {
            press.live()?;
        }
        if replace_text(self.0, &payload, budget) {
            Ok(())
        } else {
            Err(Failure::Interrupted)
        }
    }

    pub fn position(self, request: &Request) -> Result<Position, Failure> {
        self.writable(request)?;
        let position = read_position(|message| self.message(message, request))?;
        self.writable(request)?;
        Ok(position)
    }

    pub fn inspect_snapshot(
        identity: Identity,
        verify: impl Fn() -> Result<(), Failure>,
    ) -> Result<EditSnapshot, Failure> {
        verify()?;
        let edit = Self(HWND(identity.focus_handle() as *mut _));
        let (_, thread) = inspect(edit.0, identity.process)?;
        let expires = Instant::now() + Duration::from_millis(30);
        let position = read_position(|message| {
            verify()?;
            let timeout = expires
                .saturating_duration_since(Instant::now())
                .as_millis() as u32;
            if timeout == 0 {
                return Err(Failure::TargetChanged);
            }
            native_message(edit.0, message, timeout)
        })?;
        let snapshot = edit.bind_position(identity, position)?;
        if snapshot.thread != thread {
            return Err(Failure::TargetChanged);
        }
        verify()?;
        Ok(snapshot)
    }

    pub fn bind_position(
        self,
        identity: Identity,
        position: Position,
    ) -> Result<EditSnapshot, Failure> {
        let (_, thread) = inspect(self.0, identity.process)?;
        if self.0.0 as usize != identity.focus_handle() || focus_window(thread)? != self.0 {
            return Err(Failure::TargetChanged);
        }
        Ok(EditSnapshot {
            child: self.0.0 as usize,
            thread,
            position,
        })
    }

    fn writable(self, request: &Request) -> Result<i32, Failure> {
        request.live()?;
        let (style, thread) = inspect(self.0, request.target.identity.process)?;
        if self.0.0 as usize != request.target.identity.focus_handle()
            || focus_window(thread)? != self.0
        {
            return Err(Failure::TargetChanged);
        }
        request.live()?;
        Ok(style)
    }

    fn message(self, message: u32, request: &Request) -> Result<usize, Failure> {
        request.live()?;
        let limit = request.remaining().as_millis().clamp(1, 35) as u32;
        let result = native_message(self.0, message, limit)?;
        request.live()?;
        Ok(result)
    }
}

fn read_position(mut read: impl FnMut(u32) -> Result<usize, Failure>) -> Result<Position, Failure> {
    let selection = read(EM_GETSEL)?;
    let length = read(WM_GETTEXTLENGTH)?;
    if selection != read(EM_GETSEL)? {
        return Err(Failure::TargetChanged);
    }
    let selection = u32::try_from(selection).map_err(|_| Failure::Unavailable)?;
    let length = u32::try_from(length).map_err(|_| Failure::Unavailable)?;
    Position::new(selection & 0xffff, selection >> 16, length).ok_or(Failure::Unavailable)
}

fn read_profile(style: i32, limit: usize) -> Result<EditProfile, Failure> {
    let limit = u32::try_from(limit).map_err(|_| Failure::Unavailable)?;
    if limit == 0 {
        return Err(Failure::Unavailable);
    }
    Ok(EditProfile {
        multiline: style & ES_MULTILINE != 0,
        limit,
    })
}

fn replace_text(hwnd: HWND, payload: &[u16], timeout: u32) -> bool {
    if payload.last() != Some(&0) {
        return false;
    }
    // SAFETY: EM_REPLACESEL is a system message below WM_USER. User32 marshals the owned
    // NUL-terminated text for the verified Unicode Edit in another process. A timeout never
    // triggers another attempt. The receiver can only use this fixed payload.
    unsafe {
        SendMessageTimeoutW(
            hwnd,
            EM_REPLACESEL,
            WPARAM(1),
            LPARAM(payload.as_ptr() as isize),
            SMTO_ABORTIFHUNG | SMTO_BLOCK | SMTO_ERRORONEXIT,
            timeout,
            None,
        )
        .0 != 0
    }
}

fn focus_window(thread: u32) -> Result<HWND, Failure> {
    if thread == 0 {
        return Err(Failure::TargetChanged);
    }
    let mut info = GUITHREADINFO {
        cbSize: size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: Windows fills the correctly sized GUI thread metadata for the focused control.
    unsafe { GetGUIThreadInfo(thread, &mut info) }.map_err(|_| Failure::TargetChanged)?;
    Ok(info.hwndFocus)
}

fn inspect(hwnd: HWND, expected_process: u32) -> Result<(i32, u32), Failure> {
    if hwnd.is_invalid() {
        return Err(Failure::Unavailable);
    }
    let mut class = [0u16; 12];
    let mut process = 0;
    // SAFETY: These calls inspect only window identity/class/style and writable local metadata.
    let (length, thread, unicode) = unsafe {
        (
            GetClassNameW(hwnd, &mut class),
            GetWindowThreadProcessId(hwnd, Some(&mut process)),
            IsWindowUnicode(hwnd).as_bool(),
        )
    };
    if thread == 0
        || process != expected_process
        || !unicode
        || length != 4
        || !String::from_utf16_lossy(&class[..4]).eq_ignore_ascii_case("Edit")
    {
        return Err(Failure::Unavailable);
    }
    let style = window_style(hwnd)?;
    if style & (ES_PASSWORD | ES_READONLY) != 0 {
        return Err(Failure::Protected);
    }
    if style & (ES_NUMBER | ES_UPPERCASE | ES_LOWERCASE | ES_OEMCONVERT) != 0 {
        return Err(Failure::Unavailable);
    }
    Ok((style, thread))
}

fn native_message(hwnd: HWND, message: u32, limit: u32) -> Result<usize, Failure> {
    let mut value = 0;
    // SAFETY: Only fixed system metadata messages are used. No text pointer or clipboard data
    // crosses this call. Windows reports failure instead of waiting on an unresponsive window.
    let sent = unsafe {
        SendMessageTimeoutW(
            hwnd,
            message,
            WPARAM(0),
            LPARAM(0),
            SMTO_ABORTIFHUNG | SMTO_BLOCK | SMTO_ERRORONEXIT,
            limit,
            Some(&mut value),
        )
    };
    (sent.0 != 0).then_some(value).ok_or(Failure::Unavailable)
}

#[cfg(test)]
mod tests;
