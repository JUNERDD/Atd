use super::{Failure, Request, Target, position::Position};
use windows::Win32::{
    Foundation::{HWND, LPARAM, WPARAM},
    UI::{
        Accessibility::IUIAutomationElement,
        Controls::EM_GETSEL,
        WindowsAndMessaging::{
            ES_MULTILINE, ES_PASSWORD, ES_READONLY, GUITHREADINFO, GWL_STYLE, GetClassNameW,
            GetGUIThreadInfo, GetWindowLongPtrW, GetWindowThreadProcessId, IsWindowUnicode,
            SMTO_ABORTIFHUNG, SMTO_BLOCK, SMTO_ERRORONEXIT, SendMessageTimeoutW, WM_GETTEXTLENGTH,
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

    pub fn representable(self, request: &Request, text: &str) -> Result<(), Failure> {
        let style = self.writable(request)?;
        let mut characters = text.chars().peekable();
        while let Some(ch) = characters.next() {
            match ch {
                '\r' if style & ES_MULTILINE != 0 && characters.next_if_eq(&'\n').is_some() => {}
                '\t' if style & ES_MULTILINE != 0 => {}
                _ if ch.is_control() => return Err(Failure::Unavailable),
                _ => {}
            }
        }
        Ok(())
    }

    pub fn position(self, request: &Request) -> Result<Position, Failure> {
        self.writable(request)?;
        let position = read_position(|message| self.message(message, request))?;
        self.writable(request)?;
        Ok(position)
    }

    pub fn peek(target: Target) -> Option<bool> {
        target.verify(false).ok()?;
        let hwnd = HWND(target.identity.window_handle() as *mut std::ffi::c_void);
        // SAFETY: Find the current focus child on this already-verified native GUI thread.
        let thread = unsafe { GetWindowThreadProcessId(hwnd, None) };
        let edit = Self(focus_window(thread).ok()?);
        inspect(edit.0, target.identity.process).ok()?;
        let packed = native_message(edit.0, EM_GETSEL, 25).ok()?;
        target.verify(false).ok()?;
        let start = packed & 0xffff;
        let end = packed >> 16;
        (start <= end && end < u16::MAX as usize).then_some(start != end)
    }

    fn writable(self, request: &Request) -> Result<i32, Failure> {
        request.live()?;
        let (style, thread) = inspect(self.0, request.target.identity.process)?;
        if focus_window(thread)? != self.0 {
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
    let (length, thread, style, unicode) = unsafe {
        (
            GetClassNameW(hwnd, &mut class),
            GetWindowThreadProcessId(hwnd, Some(&mut process)),
            GetWindowLongPtrW(hwnd, GWL_STYLE) as i32,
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
    if style & (ES_PASSWORD | ES_READONLY) != 0 {
        return Err(Failure::Protected);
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
mod tests {
    use super::{super::position::Observation, *};
    use windows::{
        Win32::UI::{
            Controls::{EM_REPLACESEL, EM_SETSEL},
            WindowsAndMessaging::{
                CreateWindowExW, DestroyWindow, SendMessageW, WINDOW_EX_STYLE, WS_POPUP,
            },
        },
        core::w,
    };

    struct Fixture(HWND);

    impl Fixture {
        fn open() -> Self {
            // SAFETY: A private, hidden Windows Edit control containing only the fixture text.
            Self(
                unsafe {
                    CreateWindowExW(
                        WINDOW_EX_STYLE::default(),
                        w!("Edit"),
                        w!("A旧Z"),
                        WS_POPUP,
                        0,
                        0,
                        80,
                        24,
                        None,
                        None,
                        None,
                        None,
                    )
                }
                .unwrap(),
            )
        }

        fn select(&self, start: usize, end: isize) {
            // SAFETY: The test owns this Edit on the current thread and sends only numeric offsets.
            unsafe { SendMessageW(self.0, EM_SETSEL, Some(WPARAM(start)), Some(LPARAM(end))) };
        }

        fn read(&self) -> Position {
            read_position(|message| native_message(self.0, message, 25)).unwrap()
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            // SAFETY: The fixture owns the HWND and destroys it on the thread that created it.
            let _ = unsafe { DestroyWindow(self.0) };
        }
    }

    #[test]
    #[ignore = "requires a native Windows window station"]
    fn native_edit_fixture_observes_only_actual_edit_progress() {
        let edit = Fixture::open();
        edit.select(1, 2);
        let before = edit.read();
        assert_eq!(before, Position::new(1, 2, 3).unwrap());
        let expected = before.replaced(3).unwrap();
        assert_eq!(before.observe(expected, edit.read()), Observation::Waiting);

        edit.select(0, 0);
        assert_eq!(before.observe(expected, edit.read()), Observation::Changed);
        edit.select(1, 2);

        // SAFETY: This synchronous same-thread message writes only the NUL-terminated fixture
        // value to our own hidden Edit. It uses no clipboard and sends no input to other windows.
        unsafe {
            SendMessageW(
                edit.0,
                EM_REPLACESEL,
                Some(WPARAM(0)),
                Some(LPARAM(w!("中𐐷").as_ptr() as isize)),
            )
        };
        assert_eq!(edit.read(), Position::new(4, 4, 5).unwrap());
        assert_eq!(
            before.observe(expected, edit.read()),
            Observation::Candidate
        );
    }
}
