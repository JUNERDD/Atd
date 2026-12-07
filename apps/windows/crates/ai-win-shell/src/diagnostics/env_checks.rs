use serde_json::{Value, json};
use webview2_com::Microsoft::Web::WebView2::Win32::GetAvailableCoreWebView2BrowserVersionString;
use windows::{
    Devices::Enumeration::{DeviceAccessInformation, DeviceAccessStatus, DeviceClass},
    Graphics::Capture::GraphicsCaptureSession,
    Media::Ocr::OcrEngine,
    Win32::{
        Foundation::{APPMODEL_ERROR_NO_PACKAGE, ERROR_INSUFFICIENT_BUFFER, HWND},
        Security::{Cryptography::*, WinTrust::*},
        Storage::Packaging::Appx::GetCurrentPackageFullName,
        System::{
            Com::*,
            Registry::*,
            SystemInformation::{
                IMAGE_FILE_MACHINE, IMAGE_FILE_MACHINE_AMD64, IMAGE_FILE_MACHINE_ARM64,
                IMAGE_FILE_MACHINE_I386, IMAGE_FILE_MACHINE_UNKNOWN,
            },
            Threading::*,
        },
        UI::Accessibility::{CUIAutomation, IUIAutomation},
    },
    core::{HSTRING, PCWSTR, PWSTR, w},
};

fn check(id: &str, layer: &str, status: &str, reason: &str) -> Value {
    json!({"id":id,"layer":layer,"status":status,"reasonCode":reason,"durationMs":0,"metrics":[]})
}
fn probed(id: &str, layer: &str, result: Option<bool>) -> Value {
    let (status, reason) = match result {
        Some(true) => ("pass", "available"),
        Some(false) => ("warn", "unavailable"),
        None => ("skipped", "probe_unavailable"),
    };
    check(id, layer, status, reason)
}

fn runtime() -> Option<String> {
    // SAFETY: The WebView2 loader allocates version using CoTaskMemAlloc.
    unsafe {
        let mut version = PWSTR::null();
        GetAvailableCoreWebView2BrowserVersionString(PCWSTR::null(), &mut version).ok()?;
        if version.is_null() {
            return None;
        }
        let s = version.to_string().ok();
        CoTaskMemFree(Some(version.as_ptr().cast()));
        s.filter(|v| !v.is_empty())
    }
}

fn signed() -> Option<bool> {
    let exe = HSTRING::from(std::env::current_exe().ok()?.as_os_str());
    let mut file = WINTRUST_FILE_INFO {
        cbStruct: size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: PCWSTR(exe.as_ptr()),
        ..Default::default()
    };
    let mut data = WINTRUST_DATA {
        cbStruct: size_of::<WINTRUST_DATA>() as u32,
        dwUnionChoice: WTD_CHOICE_FILE,
        dwUIChoice: WTD_UI_NONE,
        Anonymous: WINTRUST_DATA_0 { pFile: &mut file },
        dwStateAction: WTD_STATEACTION_VERIFY,
        dwProvFlags: WTD_CACHE_ONLY_URL_RETRIEVAL,
        ..Default::default()
    };
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    // SAFETY: The file, path, and policy structures live through both verify and close.
    unsafe {
        let result = WinVerifyTrust(HWND::default(), &mut action, (&raw mut data).cast());
        data.dwStateAction = WTD_STATEACTION_CLOSE;
        WinVerifyTrust(HWND::default(), &mut action, (&raw mut data).cast());
        Some(result == 0)
    }
}

fn registry(sub: &str, name: PCWSTR) -> Option<bool> {
    let mut size = 0;
    // SAFETY: Size-only query. Never export registry values or personal paths.
    let result = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            &HSTRING::from(sub),
            name,
            RRF_RT_ANY,
            None,
            None,
            Some(&mut size),
        )
    };
    if result.is_ok() {
        Some(size > 0)
    } else if result.0 == 2 {
        Some(false)
    } else {
        None
    }
}
fn proxy() -> Value {
    let id = "windows.proxy";
    let layer = "network_proxy_and_clock";
    let Some((automatic, manual)) = crate::lifecycle::system_proxy::diagnostic() else {
        return probed(id, layer, None);
    };
    let mut result = if automatic && !manual {
        check(id, layer, "warn", "automatic_proxy_unsupported")
    } else {
        probed(id, layer, Some(true))
    };
    result["metrics"] = json!([{"key":"autoConfig","value":automatic.to_string()},
        {"key":"staticHttp","value":manual.to_string()}]);
    result
}

fn ocr_languages() -> Value {
    const ID: &str = "windows.ocr_languages";
    const LAYER: &str = "shell_and_toolchain";
    let mut count = 0;
    // SAFETY: A size query identifies the package of this process without reading user data.
    match unsafe { GetCurrentPackageFullName(&mut count, None) } {
        APPMODEL_ERROR_NO_PACKAGE => return check(ID, LAYER, "warn", "package_identity_missing"),
        ERROR_INSUFFICIENT_BUFFER if count > 1 => {}
        _ => return check(ID, LAYER, "skipped", "package_identity_unknown"),
    }
    match OcrEngine::AvailableRecognizerLanguages().and_then(|v| v.Size()) {
        Ok(0) => check(ID, LAYER, "warn", "language_pack_missing"),
        Ok(n) => {
            let mut result = check(ID, LAYER, "pass", "available");
            result["metrics"] = json!([{"key":"languageCount", "value":n.to_string()}]);
            result
        }
        Err(_) => check(ID, LAYER, "fail", "language_probe_failed"),
    }
}

fn installation() -> Option<bool> {
    let path = std::env::current_exe().ok()?.canonicalize().ok()?;
    if !path.file_name()?.eq_ignore_ascii_case("Atd.exe") {
        return Some(false);
    }
    let root = path.parent()?;
    let cli = root.join("bin/atd.exe");
    if cli.canonicalize().ok().as_ref() != Some(&cli) {
        return Some(false);
    }
    if cfg!(debug_assertions) {
        return Some(cli.is_file());
    }
    Some(
        [
            "resources/renderer/index.html",
            "resources/node/node.exe",
            "resources/agent-service/dist/cli.js",
        ]
        .iter()
        .all(|item| {
            let expected = root.join(item);
            expected.is_file() && expected.canonicalize().ok().as_ref() == Some(&expected)
        }),
    )
}

fn architecture() -> Value {
    let mut process = IMAGE_FILE_MACHINE::default();
    let mut native = IMAGE_FILE_MACHINE::default();
    // SAFETY: The pseudo handle refers to this process and both output fields remain valid.
    let result = unsafe { IsWow64Process2(GetCurrentProcess(), &mut process, Some(&mut native)) };
    let mut check = probed(
        "windows.architecture",
        "install_and_bundle",
        result.ok().map(|_| true),
    );
    let name = |machine| match machine {
        IMAGE_FILE_MACHINE_AMD64 => "x64",
        IMAGE_FILE_MACHINE_ARM64 => "arm64",
        IMAGE_FILE_MACHINE_I386 => "x86",
        _ => "unknown",
    };
    if check["status"] == "pass" {
        let emulated = process != IMAGE_FILE_MACHINE_UNKNOWN;
        check["metrics"] = json!([{"key":"process","value":name(if emulated {process} else {native})},
            {"key":"native","value":name(native)},{"key":"emulated","value":emulated.to_string()}]);
    }
    check
}

pub fn checks(startup: ai_win_core::diagnostics::startup::Startup) -> Vec<Value> {
    let permissions = "permissions_and_keychain";
    let install = "install_and_bundle";
    let version = runtime();
    let mut web = probed("windows.webview2", install, Some(version.is_some()));
    if let Some(v) = version {
        web["metrics"] = json!([{"key":"version","value":v}]);
    } else {
        web["status"] = json!("fail");
        web["reasonCode"] = json!("runtime_missing");
    }
    let mic = DeviceAccessInformation::CreateFromDeviceClass(DeviceClass::AudioCapture)
        .and_then(|v| v.CurrentStatus())
        .ok();
    let microphone = match mic {
        Some(DeviceAccessStatus::Allowed) => Some(true),
        Some(DeviceAccessStatus::DeniedByUser | DeviceAccessStatus::DeniedBySystem) => Some(false),
        _ => None,
    };
    // SAFETY: Both objects are released on the current STA. Neither query requests user input.
    let uia =
        unsafe { CoCreateInstance::<_, IUIAutomation>(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }
            .and_then(|a| {
                // SAFETY: UIA is owned on the current STA.
                unsafe { a.GetRootElement() }
            })
            .is_ok();
    // SAFETY: The opened system store is read only here and its handle is closed immediately.
    let certs =
        unsafe { CertOpenSystemStoreW(None, w!("ROOT")).and_then(|s| CertCloseStore(Some(s), 0)) }
            .is_ok();

    let suffix = if cfg!(debug_assertions) { ".dev" } else { "" };
    let chrome = registry(
        &format!(r"Software\Google\Chrome\NativeMessagingHosts\com.junerdd.atd.chrome{suffix}"),
        PCWSTR::null(),
    );
    let wer = std::env::var_os("LOCALAPPDATA")
        .map(|p| std::path::Path::new(&p).join("CrashDumps").is_dir());
    vec![
        web,
        probed("windows.microphone", permissions, microphone),
        check("windows.uipi", permissions, "skipped", "target_required"),
        ocr_languages(),
        startup.check(),
        probed("windows.uia", permissions, Some(uia)),
        probed(
            "windows.capture",
            permissions,
            GraphicsCaptureSession::IsSupported().ok(),
        ),
        probed("windows.signature", install, signed()),
        probed("windows.installation", install, installation()),
        architecture(),
        proxy(),
        probed("windows.root_store", "network_proxy_and_clock", Some(certs)),
        probed("windows.crash_dumps", install, wer),
        probed("windows.chrome_host", install, chrome),
    ]
}
