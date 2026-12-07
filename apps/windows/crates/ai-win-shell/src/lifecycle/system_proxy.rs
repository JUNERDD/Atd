use serde_json::{Value, json};
use windows::{
    Win32::{
        Foundation::{GlobalFree, HGLOBAL},
        Networking::WinHttp::*,
    },
    core::PWSTR,
};

fn endpoint(raw: &str) -> Option<String> {
    let candidate = if raw.contains("://") {
        raw.to_owned()
    } else {
        format!("http://{raw}")
    };
    let url = url::Url::parse(&candidate).ok()?;
    (url.scheme() == "http"
        && url.host().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && url.path() == "/")
        .then(|| url.to_string())
}

fn settings(proxy: &str, bypass: &str) -> Value {
    let exceptions: Vec<_> = bypass
        .split(';')
        .map(str::trim)
        .filter(|r| !r.is_empty() && !r.eq_ignore_ascii_case("<local>"))
        .collect();
    let mut settings = json!({"exceptions":exceptions,"excludeSimpleHostnames":bypass.split(';').any(|s|s.trim().eq_ignore_ascii_case("<local>"))});
    for item in proxy.split(';').map(str::trim).filter(|s| !s.is_empty()) {
        if let Some((kind, host)) = item.split_once('=') {
            if matches!(kind, "http" | "https")
                && let Some(url) = endpoint(host)
            {
                settings[kind] = json!(url);
            }
        } else if let Some(url) = endpoint(item) {
            settings["http"] = json!(url);
            settings["https"] = json!(url);
        }
    }
    json!({"type":"system.proxy","settings":settings})
}

struct Observed {
    frame: Value,
    automatic: bool,
}

pub fn frame() -> Option<Value> {
    observe().map(|o| o.frame)
}

pub fn diagnostic() -> Option<(bool, bool)> {
    let observed = observe()?;
    let settings = &observed.frame["settings"];
    Some((
        observed.automatic,
        settings.get("http").is_some() || settings.get("https").is_some(),
    ))
}

fn observe() -> Option<Observed> {
    fn take(ptr: PWSTR) -> String {
        if ptr.is_null() {
            return String::new();
        }
        // SAFETY: WinHTTP owns a new, null-terminated allocation for each returned string.
        unsafe {
            let value = ptr.to_string().unwrap_or_default();
            let _ = GlobalFree(Some(HGLOBAL(ptr.as_ptr().cast())));
            value
        }
    }
    let mut config = WINHTTP_CURRENT_USER_IE_PROXY_CONFIG::default();
    // SAFETY: The zeroed structure is writable; all strings returned are released below.
    unsafe { WinHttpGetIEProxyConfigForCurrentUser(&mut config) }.ok()?;
    let pac = take(config.lpszAutoConfigUrl);
    let proxy = take(config.lpszProxy);
    let bypass = take(config.lpszProxyBypass);
    let automatic = !pac.is_empty() || config.fAutoDetect.as_bool();
    // The service contract accepts static HTTP endpoints. PAC/WPAD requires per-URL resolution.
    let frame = if automatic && proxy.is_empty() {
        settings("", "")
    } else {
        settings(&proxy, &bypass)
    };
    Some(Observed { frame, automatic })
}
