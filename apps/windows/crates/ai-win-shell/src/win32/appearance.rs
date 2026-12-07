use std::mem::size_of;
use windows::{
    UI::ViewManagement::{UIColorType, UISettings},
    Win32::{
        Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0},
        Graphics::Gdi::{COLOR_HIGHLIGHT, GetSysColor},
        System::{
            Registry::*,
            Threading::{CreateEventW, WaitForSingleObject},
        },
        UI::{
            Accessibility::{HCF_HIGHCONTRASTON, HIGHCONTRASTW},
            WindowsAndMessaging::*,
        },
    },
    core::{PCWSTR, w},
};

const PERSONALIZE: PCWSTR = w!(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SystemAppearance {
    pub dark: bool,
    pub reduce_transparency: bool,
    pub accent: String,
    pub high_contrast: bool,
}

impl SystemAppearance {
    pub fn read() -> Self {
        let high_contrast = high_contrast();
        let settings = UISettings::new().ok();
        let effects = settings
            .as_ref()
            .and_then(|settings| settings.AdvancedEffectsEnabled().ok())
            .unwrap_or(true);
        let accent = settings
            .as_ref()
            .and_then(|settings| settings.GetColorValue(UIColorType::Accent).ok())
            .map(|color| (color.R, color.G, color.B))
            .unwrap_or_else(|| {
                // SAFETY: COLOR_HIGHLIGHT is a valid index and has no pointer arguments.
                let color = unsafe { GetSysColor(COLOR_HIGHLIGHT) };
                (color as u8, (color >> 8) as u8, (color >> 16) as u8)
            });
        Self {
            dark: read_dword(w!("AppsUseLightTheme")) == Some(0),
            reduce_transparency: high_contrast
                || !effects
                || read_dword(w!("EnableTransparency")) == Some(0),
            accent: format!("#{:02x}{:02x}{:02x}", accent.0, accent.1, accent.2),
            high_contrast,
        }
    }
}

#[derive(Debug)]
pub struct AppearanceWatcher {
    key: HKEY,
    event: HANDLE,
}

impl AppearanceWatcher {
    pub fn start() -> Option<Self> {
        let mut key = HKEY::default();
        // SAFETY: The subkey is a static UTF-16 string; key points to writable handle storage.
        unsafe {
            RegOpenKeyExW(HKEY_CURRENT_USER, PERSONALIZE, None, KEY_NOTIFY, &mut key)
                .ok()
                .ok()?;
        }
        // SAFETY: Null name and default security create a private auto-reset event.
        match unsafe { CreateEventW(None, false, false, PCWSTR::null()) } {
            Ok(event) => {
                let watcher = Self { key, event };
                watcher.arm().then_some(watcher)
            }
            Err(_) => {
                // SAFETY: The key was opened exactly once above.
                let _ = unsafe { RegCloseKey(key) };
                None
            }
        }
    }

    pub fn changed(&self) -> bool {
        // SAFETY: Event handle remains valid for the borrow; zero means poll.
        if unsafe { WaitForSingleObject(self.event, 0) } != WAIT_OBJECT_0 {
            return false;
        }
        self.arm();
        true
    }

    fn arm(&self) -> bool {
        // SAFETY: Both handles belong to this watcher; async notification never blocks the STA.
        unsafe {
            RegNotifyChangeKeyValue(
                self.key,
                false,
                REG_NOTIFY_CHANGE_LAST_SET,
                Some(self.event),
                true,
            )
            .is_ok()
        }
    }
}

impl Drop for AppearanceWatcher {
    fn drop(&mut self) {
        // SAFETY: Cancel notification by closing its key before closing the event.
        unsafe {
            let _ = RegCloseKey(self.key);
            let _ = CloseHandle(self.event);
        }
    }
}

fn read_dword(name: PCWSTR) -> Option<u32> {
    let mut value = 0u32;
    let mut size = size_of::<u32>() as u32;
    // SAFETY: Names are static UTF-16 and the output is one DWORD.
    unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            PERSONALIZE,
            name,
            RRF_RT_REG_DWORD,
            None,
            Some((&mut value as *mut u32).cast()),
            Some(&mut size),
        )
        .ok()
        .ok()?;
    }
    Some(value)
}

fn high_contrast() -> bool {
    let bytes = size_of::<HIGHCONTRASTW>() as u32;
    let mut info = HIGHCONTRASTW {
        cbSize: bytes,
        ..Default::default()
    };
    // SAFETY: Windows writes a HIGHCONTRASTW into the initialized struct for SPI_GETHIGHCONTRAST.
    unsafe {
        SystemParametersInfoW(
            SPI_GETHIGHCONTRAST,
            bytes,
            Some((&mut info as *mut HIGHCONTRASTW).cast()),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    }
    .is_ok()
        && info.dwFlags.contains(HCF_HIGHCONTRASTON)
}
