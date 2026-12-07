use super::{expiry::ticks, uipi};
use ai_win_driver_kit::{DriverFailure, DriverRefusalCode as Code, DriverTarget, UIPI_MESSAGE};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use windows::{
    Win32::{
        Foundation::{FILETIME, HANDLE, HWND, WAIT_TIMEOUT},
        System::{
            RemoteDesktop::ProcessIdToSessionId,
            Threading::{
                GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
                PROCESS_SYNCHRONIZE, WaitForSingleObject,
            },
        },
        UI::WindowsAndMessaging::{
            GA_ROOT, GA_ROOTOWNER, GetAncestor, GetPropW, GetWindowThreadProcessId, IsIconic,
            IsWindow, IsWindowVisible,
        },
    },
    core::HSTRING,
};

pub(crate) struct Target {
    pub wire: DriverTarget,
    pub hwnd: HWND,
    thread: u32,
    root_owner: HWND,
    process: OwnedHandle,
    property: HSTRING,
}

impl Target {
    pub(crate) fn bind(
        wire: DriverTarget,
        created: u64,
        property: &str,
    ) -> Result<Self, DriverFailure> {
        let hwnd = HWND(std::ptr::without_provenance_mut(
            wire.window_id.cast_unsigned() as usize,
        ));
        // SAFETY: No process memory access. The window handle is validated and the owned process
        // handle pins the selected process identity throughout the grant.
        unsafe {
            let handle = OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                false,
                wire.pid,
            )
            .map_err(|_| DriverFailure::new(Code::SecureInput, UIPI_MESSAGE))?;
            let process = OwnedHandle::from_raw_handle(handle.0);
            let mut creation = FILETIME::default();
            let [mut exit, mut kernel, mut user] = [FILETIME::default(); 3];
            if GetProcessTimes(handle, &mut creation, &mut exit, &mut kernel, &mut user).is_err()
                || ticks(creation) != created
            {
                return Err(DriverFailure::new(
                    Code::TargetGone,
                    "The selected process creation time changed",
                ));
            }
            let mut process_session = 0;
            let mut own_session = 0;
            if ProcessIdToSessionId(wire.pid, &mut process_session).is_err()
                || ProcessIdToSessionId(std::process::id(), &mut own_session).is_err()
                || own_session != process_session
                || !uipi::allowed(handle).unwrap_or(false)
            {
                return Err(DriverFailure::new(Code::SecureInput, UIPI_MESSAGE));
            }
            let thread = GetWindowThreadProcessId(hwnd, None);
            let target = Self {
                wire,
                hwnd,
                thread,
                root_owner: GetAncestor(hwnd, GA_ROOTOWNER),
                process,
                property: HSTRING::from(property),
            };
            target.check()?;
            Ok(target)
        }
    }

    pub(crate) fn check(&self) -> Result<(), DriverFailure> {
        let mut pid = 0;
        // SAFETY: These APIs inspect handle identity and visibility without dispatching input.
        unsafe {
            if WaitForSingleObject(HANDLE(self.process.as_raw_handle()), 0) != WAIT_TIMEOUT
                || !IsWindow(Some(self.hwnd)).as_bool()
                || GetWindowThreadProcessId(self.hwnd, Some(&mut pid)) != self.thread
                || pid != self.wire.pid
                || GetAncestor(self.hwnd, GA_ROOT) != self.hwnd
                || self.root_owner.is_invalid()
                || GetAncestor(self.hwnd, GA_ROOTOWNER) != self.root_owner
                || GetPropW(self.hwnd, &self.property).0.addr() != 1
            {
                return Err(DriverFailure::new(
                    Code::TargetGone,
                    "The granted top-level window closed or changed ownership",
                ));
            }
            if IsIconic(self.hwnd).as_bool() {
                return Err(DriverFailure::new(
                    Code::Minimized,
                    "The granted window is minimized",
                ));
            }
            if !IsWindowVisible(self.hwnd).as_bool() {
                return Err(DriverFailure::new(
                    Code::TargetGone,
                    "The granted window is hidden",
                ));
            }
        }
        Ok(())
    }
}
