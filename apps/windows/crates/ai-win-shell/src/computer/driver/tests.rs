use super::*;
use ai_win_core::capabilities::arbiter::{DeviceArbiter, DeviceResource};
use std::{
    cell::RefCell,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
};
use windows::Win32::{
    Foundation::{HANDLE, WAIT_OBJECT_0},
    System::Threading::*,
};

#[test]
#[ignore = "requires the private signed fixtures/run-blocked-print.mjs layout on Windows"]
fn blocked_print_keeps_lease_until_worker_exit() {
    let mut driver = Driver::start(1, None, &|| false).unwrap();
    let devices = DeviceArbiter::default();
    let lease = devices.claim(&[DeviceResource::ScreenCapture]).unwrap();
    let end = Instant::now() + Duration::from_secs(8);
    let original = RefCell::new(None::<OwnedHandle>);
    let cancel = || {
        if original.borrow().is_some() {
            return true;
        }
        if let Ok(value) = std::fs::read_to_string("entered-print.txt")
            && let Ok(pid) = value.parse::<u32>()
        {
            assert!(devices.claim(&[DeviceResource::ScreenCapture]).is_err());
            // SAFETY: retain only a synchronizable reference to the process named by
            // our private temporary WM_PRINT fixture. No other process is signalled.
            let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, pid) }.unwrap();
            // SAFETY: OpenProcess transferred this one handle to the fixture.
            original.replace(Some(unsafe { OwnedHandle::from_raw_handle(handle.0) }));
            return true;
        }
        Instant::now() >= end
    };
    let result = driver.call(
        DriverRequest::Capture(DriverCaptureRequest {
            target: DriverTarget {
                pid: std::process::id(),
                window_id: 1,
            },
            max_long_edge: Some(16),
        }),
        &cancel,
    );
    let failure = result.unwrap_err();
    assert_eq!(failure.code, DriverRefusalCode::Cancelled);
    assert!(!failure.may_have_dispatched);
    let process = original
        .into_inner()
        .expect("the private window never entered WM_PRINT");
    // SAFETY: this is the retained handle to the exact worker blocked in PrintWindow.
    let state = unsafe { WaitForSingleObject(HANDLE(process.as_raw_handle()), 0) };
    assert_eq!(state, WAIT_OBJECT_0);
    assert!(devices.claim(&[DeviceResource::ScreenCapture]).is_err());
    drop(lease);
    assert!(devices.claim(&[DeviceResource::ScreenCapture]).is_ok());
}
