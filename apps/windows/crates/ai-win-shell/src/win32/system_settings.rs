fn settings_uri(section: &str) -> Option<&'static str> {
    match section {
        "system-microphone" => Some("ms-settings:privacy-microphone"),
        "system-language" => Some("ms-settings:regionlanguage"),
        "system-startup" => Some("ms-settings:startupapps"),
        _ => None,
    }
}

#[cfg(windows)]
pub fn open_system_settings(
    owner: windows::Win32::Foundation::HWND,
    section: &str,
) -> Option<Result<(), String>> {
    use windows::{
        Win32::{UI::Shell::ShellExecuteW, UI::WindowsAndMessaging::SW_SHOWNORMAL},
        core::{PCWSTR, w},
    };
    let uri: Vec<_> = settings_uri(section)?.encode_utf16().chain([0]).collect();
    // SAFETY: The verb and fixed destination are null-terminated and live through the call.
    let result = unsafe {
        ShellExecuteW(
            Some(owner),
            w!("open"),
            PCWSTR(uri.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    Some(if result.0 as isize > 32 {
        Ok(())
    } else {
        Err(format!(
            "Windows Settings could not be opened ({}).",
            result.0 as isize
        ))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_only_the_three_explicit_sections() {
        assert_eq!(
            settings_uri("system-microphone"),
            Some("ms-settings:privacy-microphone")
        );
        assert_eq!(
            settings_uri("system-language"),
            Some("ms-settings:regionlanguage")
        );
        assert_eq!(
            settings_uri("system-startup"),
            Some("ms-settings:startupapps")
        );
        for input in [
            "general",
            "ms-settings:about",
            "system-startup?x=y",
            "SYSTEM-MICROPHONE",
        ] {
            assert_eq!(settings_uri(input), None);
        }
    }
}
