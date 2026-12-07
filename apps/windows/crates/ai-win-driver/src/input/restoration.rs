use crate::guard::{ForegroundWatch, Operation, Stop, active_desktop};
use ai_win_driver_kit::{DriverFailure, DriverRefusalCode as Code};
use std::{
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    thread,
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::{HANDLE, HWND, WAIT_TIMEOUT},
    System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, WaitForSingleObject,
    },
    UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowThreadProcessId, IsWindowVisible, SetForegroundWindow,
    },
};

pub(super) struct PreviousWindow {
    hwnd: HWND,
    thread: u32,
    pid: u32,
    process: OwnedHandle,
}

impl PreviousWindow {
    pub(super) fn capture(hwnd: HWND) -> Option<Self> {
        let mut pid = 0;
        // SAFETY: The original foreground identity is captured by an owned process handle. The
        // caller also watches this HWND for destruction before invoking this function.
        unsafe {
            let thread = GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if thread == 0 || GetForegroundWindow() != hwnd {
                return None;
            }
            let handle = OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                false,
                pid,
            )
            .ok()?;
            Some(Self {
                hwnd,
                thread,
                pid,
                process: OwnedHandle::from_raw_handle(handle.0),
            })
        }
    }

    pub(super) fn verify_foreground(&self, operation: &Operation<'_>) -> Result<(), DriverFailure> {
        // SAFETY: Verify the same native foreground instance using the process handle kept
        // since before provider activity and the observed window's original PID and thread.
        if unsafe { GetForegroundWindow() } == self.hwnd
            && self.live()
            && operation.cancellation.can_restore()
        {
            return Ok(());
        }
        operation.cancellation.stop(Stop::UserFocus);
        Err(DriverFailure::new(
            Code::Cancelled,
            "The original foreground window changed before input",
        ))
    }

    pub(super) fn activate(
        &self,
        operation: &Operation<'_>,
        watch: &ForegroundWatch<'_>,
    ) -> Result<(), DriverFailure> {
        operation.check()?;
        self.verify_foreground(operation)?;
        watch.allow_activation();
        self.verify_foreground(operation)?;
        // SAFETY: The exact previous window is still foreground. The target is the verified
        // selected instance. This uses the regular Windows foreground policy only.
        if !unsafe { SetForegroundWindow(operation.target.hwnd) }.as_bool() {
            return Err(DriverFailure::new(
                Code::NoRoute,
                "Windows declined to activate the granted window",
            ));
        }
        Ok(())
    }

    fn live(&self) -> bool {
        let mut pid = 0;
        // SAFETY: Read the original owned process handle and native window identity only.
        unsafe {
            WaitForSingleObject(HANDLE(self.process.as_raw_handle()), 0) == WAIT_TIMEOUT
                && GetWindowThreadProcessId(self.hwnd, Some(&mut pid)) == self.thread
                && pid == self.pid
                && IsWindowVisible(self.hwnd).as_bool()
        }
    }

    pub(super) fn restore(&self, operation: &Operation<'_>) -> bool {
        if !operation.cancellation.can_restore()
            || operation.target.check().is_err()
            || crate::screen_state::check().is_err()
            || active_desktop(operation.desktop, operation.target.hwnd).is_err()
            || active_desktop(operation.desktop, self.hwnd).is_err()
        {
            return false;
        }
        // SAFETY: Restore only from the exact window the driver activated, to the original
        // still-live window. Re-read both identities and the disturbance flag after COM queries.
        unsafe {
            if self.live()
                && operation.target.check().is_ok()
                && GetForegroundWindow() == operation.target.hwnd
                && operation.cancellation.can_restore()
                && SetForegroundWindow(self.hwnd).as_bool()
            {
                return self.confirm(operation);
            }
        }
        false
    }

    fn confirm(&self, operation: &Operation<'_>) -> bool {
        let until = Instant::now() + Duration::from_millis(60);
        loop {
            // SAFETY: Foreground state is observed without applying any further activation.
            let current = unsafe { GetForegroundWindow() };
            if current == self.hwnd {
                return true;
            }
            if current != operation.target.hwnd
                || !operation.cancellation.can_restore()
                || Instant::now() >= until
            {
                return false;
            }
            thread::sleep(Duration::from_millis(5));
        }
    }
}
