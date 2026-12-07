use serde_json::{Value, json};
use std::{io, os::windows::io::AsRawHandle, path::Path};
use windows::Win32::{
    Foundation::{HANDLE, WAIT_OBJECT_0},
    System::Threading::{GetExitCodeProcess, GetProcessId, WaitForSingleObject},
};

pub(super) fn record(observer: &Path, target: &str, ready: usize) -> Result<(), String> {
    super::observer_cleanup::constrain_stdio()?;
    let (output, anchors) = super::result_file::receive(observer)?;
    let directory = anchors.last().ok_or("Missing result directory.")?;
    let mut code = None;
    let check = (|| -> Result<(), String> {
        if target != env!("ATD_APP_VERSION") {
            return Err("Incorrect update result observer version.".into());
        }
        let stdin = io::stdin();
        let sdk = HANDLE(stdin.as_raw_handle());
        // SAFETY: Only an actual event in this process's own table can acknowledge readiness.
        // The caller will not resume the SDK until its waitable process and file are confirmed.
        unsafe {
            if GetProcessId(sdk) == 0 || ready == 0 {
                return Err("Missing observer startup handles.".into());
            }
            let event = HANDLE(ready as *mut _);
            windows::Win32::System::Threading::SetEvent(event).map_err(|e| e.to_string())?;
            let _ = windows::Win32::Foundation::CloseHandle(event);
        }
        completed_sdk(sdk, &mut code)?;
        super::updated::wait(observer, target)
    })();
    let report: Value = match &check {
        Ok(()) => json!({"version":target,"status":"installed","sdkExit":code}),
        Err(e) => json!({"version":target,"status":"failed","sdkExit":code,"error":e}),
    };
    super::result_file::publish(output, directory, &report)?;
    // A broken installation may be unable to launch its collector. The signed target
    // neutral can retry --collect-update-result on the same completed result.
    let _ = super::observer_cleanup::schedule(&observer.with_file_name("result.json"));
    check
}

fn completed_sdk(process: HANDLE, code: &mut Option<u32>) -> Result<(), String> {
    // SAFETY: This inherited stdin handle is used only with read-only process APIs.
    // Wait on the exact object passed to us before the SDK's first thread was resumed.
    unsafe {
        if GetProcessId(process) == 0 {
            return Err("Missing inherited SDK process.".into());
        }
        if WaitForSingleObject(process, 900_000) != WAIT_OBJECT_0 {
            return Err("Could not confirm SDK completion within fifteen minutes.".into());
        }
        let mut exit = 0;
        GetExitCodeProcess(process, &mut exit).map_err(|e| e.to_string())?;
        *code = Some(exit);
        if exit != 0 {
            return Err(format!("Velopack exited with {exit}."));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};
    #[test]
    fn reports_exact_sdk_exit_before_considering_the_installed_image() {
        let cmd = super::super::uninstall_job::system_directory()
            .unwrap()
            .join("cmd.exe");
        for code in [0, 7] {
            let mut child = Command::new(&cmd)
                .args(["/D", "/C", &format!("exit {code}")])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap();
            let mut actual = None;
            assert_eq!(
                completed_sdk(HANDLE(child.as_raw_handle()), &mut actual).is_ok(),
                code == 0
            );
            assert_eq!(actual, Some(code));
            assert_eq!(child.wait().unwrap().code(), Some(code as i32));
        }
    }
}
