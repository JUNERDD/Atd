use windows::{
    Win32::{
        Foundation::{CloseHandle, HANDLE},
        System::{
            Power::{
                PowerClearRequest, PowerCreateRequest, PowerRequestDisplayRequired,
                PowerRequestSystemRequired, PowerSetRequest,
            },
            SystemServices::{DIAGNOSTIC_REASON_SIMPLE_STRING, DIAGNOSTIC_REASON_VERSION},
            Threading::{REASON_CONTEXT, REASON_CONTEXT_0},
        },
    },
    core::{HSTRING, PWSTR},
};

#[derive(Debug)]
pub struct PowerRequestGuard {
    handle: HANDLE,
    display: bool,
}

impl PowerRequestGuard {
    pub fn acquire(reason: &str, display: bool) -> windows::core::Result<Self> {
        let reason = HSTRING::from(reason);
        let context = REASON_CONTEXT {
            Version: DIAGNOSTIC_REASON_VERSION,
            Flags: windows::Win32::System::Threading::POWER_REQUEST_CONTEXT_FLAGS(
                DIAGNOSTIC_REASON_SIMPLE_STRING,
            ),
            Reason: REASON_CONTEXT_0 {
                SimpleReasonString: PWSTR(reason.as_ptr().cast_mut()),
            },
        };
        // SAFETY: The request copies its reason while the UTF-16 buffer and context are alive.
        let handle = unsafe { PowerCreateRequest(&context) }?;
        // SAFETY: The request handle is owned. Roll back a partial acquisition before closing.
        unsafe {
            if let Err(error) = PowerSetRequest(handle, PowerRequestSystemRequired) {
                let _ = CloseHandle(handle);
                return Err(error);
            }
            if display && let Err(error) = PowerSetRequest(handle, PowerRequestDisplayRequired) {
                let _ = PowerClearRequest(handle, PowerRequestSystemRequired);
                let _ = CloseHandle(handle);
                return Err(error);
            }
        }
        Ok(Self { handle, display })
    }
}

impl Drop for PowerRequestGuard {
    fn drop(&mut self) {
        // SAFETY: This guard owns one successful pair of requests on a live power handle.
        unsafe {
            if self.display {
                let _ = PowerClearRequest(self.handle, PowerRequestDisplayRequired);
            }
            let _ = PowerClearRequest(self.handle, PowerRequestSystemRequired);
            let _ = CloseHandle(self.handle);
        }
    }
}
