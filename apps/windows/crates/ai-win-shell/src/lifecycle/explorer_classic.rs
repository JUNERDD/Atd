use super::user_registry as registry;
use ai_win_core::explorer_protocol::{KNOWN_MENU_LABELS, menu_label_for_chinese};
use std::path::Path;
use windows::{
    Win32::{
        Globalization::GetUserDefaultUILanguage,
        UI::Shell::{SHCNE_ASSOCCHANGED, SHCNF_IDLIST, SHChangeNotify},
    },
    core::{PCWSTR, w},
};

fn menu_label() -> &'static str {
    // SAFETY: This reads the calling user's UI language without retaining Win32 state.
    let chinese = unsafe { GetUserDefaultUILanguage() } & 0x03ff == 4;
    menu_label_for_chinese(chinese)
}

pub fn set(image: &Path, enabled: bool) -> Result<(), String> {
    let image = image
        .to_str()
        .ok_or("Atd's install path cannot be read by Explorer.")?;
    let verb = if cfg!(debug_assertions) {
        "AtdDev"
    } else {
        "Atd"
    };
    let label = menu_label();
    let command = format!("\"{image}\" --add-file \"%1\"");
    let icon = format!("\"{image}\",0");
    let keys = ["*", "Directory"].map(|target| format!(r"Software\Classes\{target}\shell\{verb}"));
    let owned = |key: &str| -> Result<bool, String> {
        Ok(registry::text(key, w!("AtdInstallImage"))?
            .is_some_and(|value| value.eq_ignore_ascii_case(image)))
    };
    if enabled {
        // Check both file and directory keys before claiming either. A partial Atd write has a
        // marker and can be retried. Another install's verb is never taken over.
        for key in &keys {
            if !owned(key)? && !registry::empty(key)? {
                return Err(
                    "An Explorer verb with the same name belongs to another installation.".into(),
                );
            }
            let operation = format!(r"{key}\command");
            if registry::text(&operation, PCWSTR::null())?
                .is_some_and(|value| !value.eq_ignore_ascii_case(&command))
            {
                return Err("Atd's Explorer verb points to a different executable.".into());
            }
        }
    }
    for key in &keys {
        let operation = format!(r"{key}\command");
        if enabled {
            registry::set_text(key, w!("AtdInstallImage"), image)?;
            registry::set_text(key, PCWSTR::null(), label)?;
            registry::set_text(key, w!("Icon"), &icon)?;
            registry::set_text(key, w!("MultiSelectModel"), "Player")?;
            registry::set_text(&operation, PCWSTR::null(), &command)?;
        } else if owned(key)? {
            delete_matching(&operation, PCWSTR::null(), &[&command])?;
            registry::delete_empty(&operation)?;
            delete_matching(key, PCWSTR::null(), KNOWN_MENU_LABELS)?;
            delete_matching(key, w!("Icon"), &[&icon])?;
            delete_matching(key, w!("MultiSelectModel"), &["Player"])?;
            delete_matching(key, w!("AtdInstallImage"), &[image])?;
            registry::delete_empty(key)?;
        }
    }
    // SAFETY: Association invalidation has no item-specific payload.
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None) };
    Ok(())
}

fn delete_matching(key: &str, name: PCWSTR, values: &[&str]) -> Result<(), String> {
    if registry::text(key, name)?.is_some_and(|actual| {
        values
            .iter()
            .any(|expected| actual.eq_ignore_ascii_case(expected))
    }) {
        registry::delete_value(key, name)?;
    }
    Ok(())
}
