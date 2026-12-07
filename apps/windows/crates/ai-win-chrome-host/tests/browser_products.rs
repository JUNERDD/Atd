#![cfg(windows)]

use ai_win_chrome_host::identity::{
    HeldProcess, VerifiedBrowserExt, current_sid, hold_image, verified_browser,
};
use std::{fs, io, path::PathBuf};

fn fixture(name: &str) -> PathBuf {
    let path = std::env::var_os(name).map(PathBuf::from).expect(name);
    assert!(
        path.is_absolute(),
        "{name} must be an absolute fixture path"
    );
    path
}

#[test]
#[ignore = "needs installed vendor-signed browser images and an official Chromium snapshot"]
fn verifies_three_desktop_products_and_rejects_unsigned_chromium() {
    for (variable, expected) in [
        ("ATD_TEST_CHROME_EXE", "chrome"),
        ("ATD_TEST_EDGE_EXE", "edge"),
        ("ATD_TEST_BRAVE_EXE", "brave"),
    ] {
        let path = fixture(variable);
        let file = hold_image(&path).unwrap_or_else(|error| panic!("{variable}: {error}"));
        let actual =
            verified_browser(&file, &path).unwrap_or_else(|error| panic!("{variable}: {error}"));
        assert_eq!(actual.vendor, expected, "{variable}");
        assert_eq!(actual.fingerprint.len(), 64, "{variable}");
    }
    let chromium = fixture("ATD_TEST_CHROMIUM_EXE");
    assert!(
        chromium
            .file_name()
            .unwrap()
            .eq_ignore_ascii_case("chrome.exe")
    );
    let chromium_file = hold_image(&chromium).expect("read the explicit Chromium image");
    assert!(verified_browser(&chromium_file, &chromium).is_err());
}

#[test]
#[ignore = "needs an installed vendor-signed Brave fixture image"]
fn rejects_the_same_signed_brave_image_outside_its_install_location() -> io::Result<()> {
    let source = fixture("ATD_TEST_BRAVE_EXE");
    let folder = std::env::temp_dir().join(format!("atd-brave-image-{}", std::process::id()));
    fs::create_dir(&folder)?;
    let copied = folder.join("brave.exe");
    let verification = (|| {
        fs::copy(&source, &copied)?;
        let file = hold_image(&copied)?;
        Ok::<_, io::Error>(verified_browser(&file, &copied))
    })();
    fs::remove_dir_all(&folder)?;
    assert_eq!(
        verification?.unwrap_err().kind(),
        io::ErrorKind::PermissionDenied
    );
    Ok(())
}

#[test]
#[ignore = "needs an already-running Arc in an isolated fixture user session"]
fn requires_the_live_registered_arc_application() {
    let pid = std::env::var("ATD_TEST_ARC_PID")
        .expect("set an explicitly selected Arc fixture PID")
        .parse::<u32>()
        .unwrap();
    let sid = current_sid().unwrap();
    let process = HeldProcess::open(pid, &sid).unwrap();
    assert!(
        process
            .path
            .file_name()
            .unwrap()
            .eq_ignore_ascii_case("Arc.exe")
    );
    assert!(verified_browser(&process.file, &process.path).is_err());
    let actual = process.verified_browser().unwrap();
    assert_eq!(actual.vendor, "arc");
    assert_eq!(actual.fingerprint.len(), 64);
    let other = HeldProcess::open(std::process::id(), &sid).unwrap();
    assert!(other.verified_browser().is_err());
}
