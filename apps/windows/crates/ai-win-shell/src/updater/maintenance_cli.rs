use serde::{Deserialize, Serialize};
use std::{
    ffi::OsString,
    io::{BufRead, BufReader, Read, Write},
    process::{Command, ExitCode, Stdio},
    sync::mpsc,
    thread,
    time::Duration,
};

#[derive(Serialize, Deserialize)]
struct Receipt {
    #[serde(rename = "atdPendingUpdate")]
    protocol: u8,
    pid: u32,
    error: Option<String>,
    verified: Option<serde_json::Value>,
    outcome: Option<(String, std::path::PathBuf)>,
}

pub fn report(
    result: Result<(), String>,
    verified: Option<serde_json::Value>,
    outcome: Option<(String, std::path::PathBuf)>,
) {
    let message = Receipt {
        protocol: 1,
        pid: std::process::id(),
        error: result.err(),
        verified,
        outcome,
    };
    let mut output = std::io::stdout().lock();
    if serde_json::to_writer(&mut output, &message).is_ok() {
        let _ = output.write_all(b"\n").and_then(|()| output.flush());
    }
}

pub fn command(args: &[OsString]) -> Option<ExitCode> {
    let check = match args.first()?.to_str()? {
        "--install-pending-update" => false,
        "--check-and-install-update"
            if option_env!("ATD_WINDOWS_REHEARSAL_MIRROR_ID").is_some() =>
        {
            true
        }
        _ => return None,
    };
    let result = match &args[1..] {
        [] => launch(false, check),
        [option] if option == "--no-restart" => launch(true, check),
        _ => Err("Expected --install-pending-update [--no-restart].".into()),
    };
    Some(match result {
        Ok(receipt) if receipt.outcome.is_some() => {
            let (version, path) = receipt.outcome.expect("checked update result");
            println!(
                "{}",
                serde_json::json!({"handoff":true,"status":"pending","pid":receipt.pid,"verified":receipt.verified,"resultFile":path,"version":version})
            );
            ExitCode::from(75)
        }
        Ok(receipt) => {
            println!(
                "{}",
                serde_json::json!({"handoff":true,"pid":receipt.pid,"verified":receipt.verified})
            );
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    })
}

fn launch(no_restart: bool, check: bool) -> Result<Receipt, String> {
    // The command process owns its result. A failed or cancelled request leaves the
    // independently running shell (and its supervised service) available to the user.
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let held = atd_install::authenticode::hold(&exe)?;
    atd_install::authenticode::product(
        &exe,
        &held,
        option_env!("ATD_WINDOWS_PUBLISHER_SHA256").ok_or("Missing release signer.")?,
    )?;
    let mut command = Command::new(&exe);
    command.arg("--pending-update-session");
    if check {
        command.arg("--check-mirror");
    }
    if no_restart {
        command.arg("--no-restart");
    }
    let mut child = command
        .stdin(Stdio::from(requester_handle()?))
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let pid = child.id();
    let stream = child
        .stdout
        .take()
        .ok_or("Missing maintenance response channel.")?;
    let (tx, rx) = mpsc::channel();
    thread::Builder::new()
        .name("atd-update-receipt".into())
        .spawn(move || {
            let mut line = Vec::new();
            let result = BufReader::new(stream)
                .take(16385)
                .read_until(b'\n', &mut line)
                .map_err(|e| e.to_string())
                .and_then(|n| {
                    if n > 16384 || line.last() != Some(&b'\n') {
                        return Err("Atd closed without a maintenance receipt.".into());
                    }
                    serde_json::from_slice::<Receipt>(&line).map_err(|e| e.to_string())
                });
            let _ = tx.send(result);
        })
        .map_err(|e| e.to_string())?;
    let receipt = rx
        .recv_timeout(Duration::from_secs(if check { 1230 } else { 200 }))
        .map_err(|_| "Timed out waiting for the pending update request.")??;
    if receipt.protocol != 1 || receipt.pid != pid {
        return Err("Invalid maintenance response identity.".into());
    }
    match &receipt.error {
        Some(e) => Err(format!("Atd PID {pid}: {e}")),
        None => Ok(receipt),
    }
}

fn requester_handle() -> Result<std::os::windows::io::OwnedHandle, String> {
    use windows::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
    };
    // SAFETY: The child receives wait and query rights to the actual short-lived requester.
    let h = unsafe {
        OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            false,
            std::process::id(),
        )
    }
    .map_err(|e| e.to_string())?;
    Ok(crate::lifecycle::process::own(h))
}
pub(super) fn wait_for_requester() {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{
        Foundation::HANDLE,
        System::Threading::{GetProcessId, WaitForSingleObject},
    };
    let input = std::io::stdin();
    let handle = HANDLE(input.as_raw_handle());
    // SAFETY: The signed requester supplies a waitable process handle as stdin. Wait only
    // after delivering the receipt and never indefinitely if the requester is interrupted.
    unsafe {
        if GetProcessId(handle) != 0 {
            let _ = WaitForSingleObject(handle, 10_000);
        }
    }
}
