use ai_win_core::localization::Locale;
use ai_win_relay::{LoopbackOrigin, RendererSource};
use windows::{
    Win32::{
        Foundation::HWND,
        Globalization::GetUserPreferredUILanguages,
        System::{
            Ole::{OleInitialize, OleUninitialize},
            WinRT::{RO_INIT_SINGLETHREADED, RoInitialize, RoUninitialize},
        },
        UI::WindowsAndMessaging::{MB_ICONERROR, MB_OK, MessageBoxW},
    },
    core::{PCWSTR, PWSTR, w},
};

pub fn renderer_source() -> Result<RendererSource, String> {
    if cfg!(debug_assertions) {
        let origin = std::env::var("AI_RENDERER_DEV_ORIGIN")
            .unwrap_or_else(|_| "http://127.0.0.1:5181".to_owned());
        return LoopbackOrigin::parse(&origin)
            .map(RendererSource::DevServer)
            .ok_or_else(|| "The renderer development origin must be loopback HTTP.".to_owned());
    }
    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    let root = exe
        .parent()
        .ok_or("Atd's installation directory is unavailable.")?;
    Ok(RendererSource::Bundle(
        root.join("resources").join("renderer"),
    ))
}

pub struct Apartment(bool);

impl Apartment {
    pub fn open() -> Result<Self, String> {
        // SAFETY: No previous COM apartment exists on this (main) thread.
        unsafe { OleInitialize(None) }.map_err(|error| error.to_string())?;
        // SAFETY: RoInitialize uses the same STA model; each successful call is balanced.
        Ok(Self(
            unsafe { RoInitialize(RO_INIT_SINGLETHREADED) }.is_ok(),
        ))
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: This guard drops on the thread and apartment it initialized.
        unsafe {
            if self.0 {
                RoUninitialize();
            }
            OleUninitialize();
        }
    }
}

pub fn report_startup_failure(message: &str) {
    eprintln!("{message}");
    show_error(None, message);
}

pub fn show_error(owner: Option<HWND>, message: &str) {
    let title: PCWSTR = w!("Atd");
    let message: Vec<_> = message.encode_utf16().chain([0]).collect();
    // SAFETY: The string is NUL-terminated and remains alive for the entire modal call.
    unsafe { MessageBoxW(owner, PCWSTR(message.as_ptr()), title, MB_OK | MB_ICONERROR) };
}

pub fn system_locale() -> Locale {
    const MUI_LANGUAGE_NAME: u32 = 8;
    let (mut count, mut chars) = (0, 0);
    // SAFETY: The first call discovers capacity. A bounded buffer covers the second call.
    unsafe {
        if GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, None, &mut chars).is_err()
            || !(2..=16_384).contains(&chars)
        {
            return Locale::default();
        }
        let mut buffer = vec![0u16; chars as usize];
        if GetUserPreferredUILanguages(
            MUI_LANGUAGE_NAME,
            &mut count,
            Some(PWSTR(buffer.as_mut_ptr())),
            &mut chars,
        )
        .is_err()
        {
            return Locale::default();
        }
        let tags = String::from_utf16_lossy(&buffer);
        Locale::from_preferred_languages(tags.split('\0').take(count as usize))
    }
}
