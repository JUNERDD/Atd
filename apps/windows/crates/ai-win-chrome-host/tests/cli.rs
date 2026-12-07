use ai_win_chrome_host::hello;
use std::process::Command;

#[test]
fn no_origin_is_usage_error_and_never_writes_stdout() {
    let result = Command::new(env!("CARGO_BIN_EXE_atd-chrome-host"))
        .output()
        .unwrap();
    assert_eq!(result.status.code(), Some(64));
    assert!(result.stdout.is_empty());
    assert!(String::from_utf8_lossy(&result.stderr).contains("expected the caller origin"));
}

#[test]
fn invalid_origin_is_usage_error_and_never_writes_stdout() {
    let result = Command::new(env!("CARGO_BIN_EXE_atd-chrome-host"))
        .arg("https://example.invalid/")
        .output()
        .unwrap();
    assert_eq!(result.status.code(), Some(64));
    assert!(result.stdout.is_empty());
    assert!(
        String::from_utf8_lossy(&result.stderr).contains("expected a Chromium extension origin")
    );
}

#[cfg(not(windows))]
#[test]
fn no_windows_listener_is_unavailable_with_an_origin() {
    assert_unavailable();
}

// Run this explicitly in an isolated Windows user session whose Atd application is stopped.
#[cfg(windows)]
#[test]
#[ignore = "requires a Windows fixture user with no Atd process"]
fn no_windows_listener_is_unavailable_with_an_origin() {
    assert_unavailable();
}

fn assert_unavailable() {
    let result = Command::new(env!("CARGO_BIN_EXE_atd-chrome-host"))
        .arg(hello::origin())
        .arg("--parent-window=0")
        .output()
        .unwrap();
    assert_eq!(result.status.code(), Some(69));
    assert!(result.stdout.is_empty());
    assert!(String::from_utf8_lossy(&result.stderr).contains("Atd is not listening"));
}
