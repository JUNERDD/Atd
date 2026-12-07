use serde_json::json;
use std::{
    ffi::OsStr,
    io,
    os::windows::ffi::OsStrExt,
    path::{Path, PathBuf},
    process::Command,
};
use windows::{
    Win32::System::Registry::*,
    core::{HSTRING, PCWSTR, w},
};

use super::{super::process::pinned_sibling, extension_mirror::replace_file};
use ai_win_chrome_host::{
    hello,
    identity::{self, verified_browser},
};

struct Browser {
    label: &'static str,
    profile: &'static str,
    registry: &'static str,
    policy: &'static str,
    setup: Option<DesktopSetup>,
}

struct DesktopSetup {
    vendor: &'static str,
    executable: &'static str,
    url: &'static str,
}

static BROWSERS: &[Browser] = &[
    Browser {
        label: "Google Chrome",
        profile: r"Google\Chrome\User Data",
        registry: r"Software\Google\Chrome",
        policy: r"Software\Policies\Google\Chrome",
        setup: Some(DesktopSetup {
            vendor: "chrome",
            executable: r"Google\Chrome\Application\chrome.exe",
            url: "chrome://extensions",
        }),
    },
    Browser {
        label: "Microsoft Edge",
        profile: r"Microsoft\Edge\User Data",
        registry: r"Software\Microsoft\Edge",
        policy: r"Software\Policies\Microsoft\Edge",
        setup: Some(DesktopSetup {
            vendor: "edge",
            executable: r"Microsoft\Edge\Application\msedge.exe",
            url: "edge://extensions",
        }),
    },
    Browser {
        label: "Brave",
        profile: r"BraveSoftware\Brave-Browser\User Data",
        registry: r"Software\BraveSoftware\Brave-Browser",
        policy: r"Software\Policies\BraveSoftware\Brave",
        setup: Some(DesktopSetup {
            vendor: "brave",
            executable: r"BraveSoftware\Brave-Browser\Application\brave.exe",
            url: "brave://extensions",
        }),
    },
    Browser {
        label: "Chromium",
        profile: r"Chromium\User Data",
        registry: r"Software\Chromium",
        policy: r"Software\Policies\Chromium",
        setup: None,
    },
    Browser {
        label: "Arc",
        profile: r"Packages\TheBrowserCompany.Arc_ttt1ap7aakyb4\LocalCache\Local\Arc\User Data",
        registry: r"Software\Google\Chrome",
        policy: r"Software\Policies\Google\Chrome",
        setup: None,
    },
];

pub fn local_app_data() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
}

pub fn install() -> (&'static str, Vec<&'static str>) {
    let Some(local) = local_app_data() else {
        return ("failed", Vec::new());
    };
    // Inspect only the profile directory's presence. The channel never opens profile files.
    let browsers = discovered(&local, Path::is_dir);
    if browsers.is_empty() {
        return ("chromeMissing", Vec::new());
    }
    let Ok((exe, _held)) = pinned_sibling(hello::EXE) else {
        return ("failed", Vec::new());
    };
    let parent = local.join(hello::APP_ID).join("NativeMessagingHosts");
    let path = parent.join(format!("{}.json", hello::HOST_NAME));
    let value = json!({
        "name":hello::HOST_NAME, "description":"Atd for Chrome",
        "path":exe, "type":"stdio", "allowed_origins":[hello::origin()]
    });
    if replace_file(
        &path,
        &serde_json::to_vec(&value).expect("serialize manifest"),
    )
    .is_err()
    {
        return ("failed", Vec::new());
    }
    let mut installed = Vec::new();
    for browser in &browsers {
        if !launch_blocked(browser) && register(browser, &path).is_ok() {
            installed.push(browser.label);
        }
    }
    installed.sort_unstable();
    let status = if installed.len() == browsers.len() {
        "installed"
    } else {
        "failed"
    };
    (status, installed)
}

fn discovered(local: &Path, exists: impl Fn(&Path) -> bool) -> Vec<&'static Browser> {
    BROWSERS
        .iter()
        .filter(|browser| exists(&local.join(browser.profile)))
        .collect()
}

fn register(browser: &Browser, path: &Path) -> io::Result<()> {
    let subkey = HSTRING::from(registry_subkey(browser));
    let value: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    for view in [KEY_WOW64_32KEY, KEY_WOW64_64KEY] {
        // SAFETY: The key name and default REG_SZ data remain live. Only HKCU is writable.
        unsafe {
            let mut key = HKEY::default();
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                &subkey,
                None,
                PCWSTR::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_SET_VALUE | view,
                None,
                &mut key,
                None,
            )
            .ok()
            .map_err(identity::io_error)?;
            let result = RegSetKeyValueW(
                key,
                PCWSTR::null(),
                PCWSTR::null(),
                REG_SZ.0,
                Some(value.as_ptr().cast()),
                (value.len() * 2) as u32,
            );
            let _ = RegCloseKey(key);
            result.ok().map_err(identity::io_error)?;
        }
    }
    Ok(())
}

fn registry_subkey(browser: &Browser) -> String {
    format!(
        r"{}\NativeMessagingHosts\{}",
        browser.registry,
        hello::HOST_NAME
    )
}

fn launch_blocked(browser: &Browser) -> bool {
    [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER]
        .into_iter()
        .any(|hive| {
            [RRF_SUBKEY_WOW6464KEY, RRF_SUBKEY_WOW6432KEY]
                .into_iter()
                .any(|view| {
                    let mut value = 1u32;
                    let mut len = size_of::<u32>() as u32;
                    // SAFETY: Read only the launch policy's DWORD into bounded valid storage.
                    let result = unsafe {
                        RegGetValueW(
                            hive,
                            &HSTRING::from(browser.policy),
                            w!("NativeHostsExecutablesLaunchDirectly"),
                            view | RRF_RT_REG_DWORD,
                            None,
                            Some((&raw mut value).cast()),
                            Some(&mut len),
                        )
                    };
                    result.is_ok() && value == 0
                })
        })
}

pub fn open_extensions(active: impl Fn() -> bool) -> Result<(), String> {
    let roots = [
        "ProgramW6432",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "LOCALAPPDATA",
    ]
    .into_iter()
    .filter_map(std::env::var_os)
    .map(PathBuf::from)
    .filter(|p| p.is_absolute())
    .collect::<Vec<_>>();
    for setup in BROWSERS.iter().filter_map(|browser| browser.setup.as_ref()) {
        for root in &roots {
            let exe = root.join(setup.executable);
            let Ok(held) = identity::hold_image(&exe) else {
                continue;
            };
            if verified_browser(&held, &exe).is_ok_and(|identity| identity.vendor == setup.vendor) {
                if !active() {
                    return Err("The Atd document closed".into());
                }
                return Command::new(exe)
                    .arg(OsStr::new(setup.url))
                    .spawn()
                    .map(|_| ())
                    .map_err(|_| "Cannot open the browser's extension settings".into());
            }
        }
    }
    Err("Open your browser’s extension settings directly to continue setup.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovers_each_profile_and_uses_four_current_user_host_keys() {
        let local = Path::new(r"C:\atd-browser-fixture");
        let profiles = [
            r"Google\Chrome\User Data",
            r"Microsoft\Edge\User Data",
            r"BraveSoftware\Brave-Browser\User Data",
            r"Chromium\User Data",
            r"Packages\TheBrowserCompany.Arc_ttt1ap7aakyb4\LocalCache\Local\Arc\User Data",
        ];
        let registrations = [
            r"Software\Google\Chrome",
            r"Software\Microsoft\Edge",
            r"Software\BraveSoftware\Brave-Browser",
            r"Software\Chromium",
            r"Software\Google\Chrome",
        ];
        for (profile, key) in profiles.into_iter().zip(registrations) {
            let expected = local.join(profile);
            let browsers = discovered(local, |path| path == expected);
            assert_eq!(browsers.len(), 1);
            assert_eq!(
                registry_subkey(browsers[0]),
                format!(r"{key}\NativeMessagingHosts\{}", hello::HOST_NAME)
            );
        }
        assert!(discovered(local, |_| false).is_empty());
        let browsers = discovered(local, |_| true);
        assert_eq!(
            browsers
                .iter()
                .filter(|browser| browser.setup.is_some())
                .count(),
            3
        );
    }
}
