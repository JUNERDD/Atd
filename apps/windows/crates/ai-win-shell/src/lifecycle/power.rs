use std::cell::Cell;
use windows::{
    Win32::{
        Foundation::{
            ERROR_INVALID_PARAMETER, ERROR_NOT_SUPPORTED, HINSTANCE, HWND, LPARAM, LRESULT, WPARAM,
        },
        System::{
            LibraryLoader::GetModuleHandleW,
            Threading::{
                GetCurrentProcess, PROCESS_POWER_THROTTLING_CURRENT_VERSION,
                PROCESS_POWER_THROTTLING_EXECUTION_SPEED, PROCESS_POWER_THROTTLING_STATE,
                ProcessPowerThrottling, SetProcessInformation,
            },
        },
        UI::WindowsAndMessaging::*,
    },
    core::{PCWSTR, w},
};

const CLASS: PCWSTR = w!("AtdSystemLifecycle");
thread_local! {
    static TRANSITION: Cell<(bool, u64)> = const { Cell::new((false, 0)) };
}

pub fn exit_ecoqos() -> windows::core::Result<()> {
    let mut state = PROCESS_POWER_THROTTLING_STATE {
        Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        ControlMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
        StateMask: 0,
    };
    // SAFETY: The current process handle is valid and the ABI receives the complete structure.
    let result = unsafe {
        SetProcessInformation(
            GetCurrentProcess(),
            ProcessPowerThrottling,
            (&raw mut state).cast(),
            size_of_val(&state) as u32,
        )
    };
    result.or_else(|error| {
        if [
            ERROR_INVALID_PARAMETER.to_hresult(),
            ERROR_NOT_SUPPORTED.to_hresult(),
        ]
        .contains(&error.code())
        {
            Ok(())
        } else {
            Err(error)
        }
    })
}

#[derive(Debug)]
pub struct Monitor {
    hwnd: HWND,
    instance: HINSTANCE,
}

impl Monitor {
    pub fn open() -> windows::core::Result<Self> {
        // SAFETY: The class name and procedure are static. The hidden top-level HWND is owned by
        // this STA and receives system power broadcasts even when the panel is hidden.
        unsafe {
            let instance = HINSTANCE(GetModuleHandleW(None)?.0);
            let class = WNDCLASSW {
                hInstance: instance,
                lpszClassName: CLASS,
                lpfnWndProc: Some(receive),
                ..Default::default()
            };
            if RegisterClassW(&class) == 0 {
                return Err(windows::core::Error::from_thread());
            }
            let mut monitor = Self {
                hwnd: HWND::default(),
                instance,
            };
            monitor.hwnd = CreateWindowExW(
                Default::default(),
                CLASS,
                w!(""),
                WS_POPUP,
                0,
                0,
                0,
                0,
                None,
                None,
                Some(instance),
                None,
            )?;
            Ok(monitor)
        }
    }

    pub fn state(&self) -> (bool, u64) {
        TRANSITION.with(Cell::get)
    }
}

impl Drop for Monitor {
    fn drop(&mut self) {
        // SAFETY: The window and registered class are owned by the current STA.
        unsafe {
            if !self.hwnd.is_invalid() {
                let _ = DestroyWindow(self.hwnd);
            }
            let _ = UnregisterClassW(CLASS, Some(self.instance));
        }
    }
}

unsafe extern "system" fn receive(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if msg == WM_POWERBROADCAST {
        let suspended = match wparam.0 as u32 {
            PBT_APMSUSPEND => Some(true),
            PBT_APMRESUMEAUTOMATIC | PBT_APMRESUMESUSPEND => Some(false),
            _ => None,
        };
        if let Some(suspended) = suspended {
            TRANSITION.with(|state| {
                let (_, revision) = state.get();
                state.set((suspended, revision.wrapping_add(1)));
            });
        }
        return LRESULT(1);
    }
    // SAFETY: Unhandled messages retain all of their original Win32 parameters.
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}
