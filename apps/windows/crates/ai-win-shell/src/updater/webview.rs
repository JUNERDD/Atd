use super::authenticode;
use ai_win_core::localization::Locale;
use std::{path::Path, process::Command};
use webview2_com::Microsoft::Web::WebView2::Win32::GetAvailableCoreWebView2BrowserVersionString;
use windows::{
    Win32::{System::Com::CoTaskMemFree, UI::WindowsAndMessaging::*},
    core::{HSTRING, PCWSTR, PWSTR, w},
};

fn installed() -> bool {
    let mut version = PWSTR::null();
    // SAFETY: The loader resolves installed runtime registration for this user/machine and
    // returns CoTaskMem-allocated UTF-16. No application-controlled browser path is supplied.
    unsafe {
        let found = GetAvailableCoreWebView2BrowserVersionString(PCWSTR::null(), &mut version)
            .is_ok()
            && !version.is_null()
            && version.to_string().is_ok_and(|s| !s.is_empty());
        CoTaskMemFree(Some(version.as_ptr().cast()));
        found
    }
}

pub fn ensure(root: &Path, locale: Locale) -> Result<(), String> {
    if installed() {
        return Ok(());
    }
    let path = root.join("resources/webview2/MicrosoftEdgeWebview2Setup.exe");
    let mut file = authenticode::hold(&path)?;
    let digest = authenticode::sha256(&mut file)?;
    let subject = authenticode::embedded(&path, &file)?.subject;
    if Some(digest.as_str()) != option_env!("ATD_WINDOWS_WEBVIEW2_SETUP_SHA256")
        || !subject
            .split(", ")
            .any(|field| field == "O=Microsoft Corporation")
    {
        return Err("Unverified Microsoft WebView2 bootstrapper.".into());
    }
    let prompt = locale
        .text("windows.updater.webview2Install")
        .unwrap_or("Atd needs Microsoft Edge WebView2. Install the runtime for this user?");
    // SAFETY: The modal belongs to this interactive launch and Cancel is the default.
    if unsafe {
        MessageBoxW(
            None,
            &HSTRING::from(prompt),
            w!("Atd"),
            MB_OKCANCEL | MB_DEFBUTTON2 | MB_ICONINFORMATION,
        )
    } != IDOK
    {
        return Err("WebView2 installation was cancelled.".into());
    }
    let status = Command::new(path)
        .args(["/silent", "/install"])
        .status()
        .map_err(|e| e.to_string())?;
    if !status.success() || !installed() {
        return Err(format!(
            "WebView2 is unavailable after installation ({status})."
        ));
    }
    Ok(())
}
