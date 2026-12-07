use super::appearance::SystemAppearance;
use std::{ffi::c_void, mem::size_of};
use windows::{
    Win32::{
        Foundation::{COLORREF, HWND},
        Graphics::{
            Dwm::*,
            Gdi::{COLOR_WINDOW, GetSysColor},
        },
        System::LibraryLoader::{GetModuleHandleW, GetProcAddress},
        UI::Controls::MARGINS,
    },
    core::{BOOL, s, w},
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Material {
    Acrylic,
    Mica,
    Stage,
    Opaque,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BackdropCapability {
    Dwm,
    Accent,
    Solid,
    Stage,
}

impl BackdropCapability {
    pub fn apply(hwnd: HWND, material: Material, system: &SystemAppearance, dark: bool) -> Self {
        let _ = attribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, &(dark as i32));
        if material == Material::Stage {
            extend_frame(hwnd, true);
            return Self::Stage;
        }
        let _ = attribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, &DWMWCP_ROUND);
        if material == Material::Opaque || system.reduce_transparency {
            let _ = attribute(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, &DWMSBT_NONE);
            set_accent(hwnd, 0, dark);
            extend_frame(hwnd, false);
            return Self::Solid;
        }
        let backdrop = match material {
            Material::Acrylic => DWMSBT_TRANSIENTWINDOW,
            Material::Mica => DWMSBT_MAINWINDOW,
            Material::Stage | Material::Opaque => {
                unreachable!("non-glass materials are handled above")
            }
        };
        let capability = if attribute(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, &backdrop).is_ok() {
            Self::Dwm
        } else if set_accent(hwnd, 3, dark) {
            // ACCENT_ENABLE_BLURBEHIND on Windows configurations without system backdrop.
            Self::Accent
        } else {
            Self::Solid
        };
        extend_frame(hwnd, capability != Self::Solid);
        capability
    }

    pub fn fill(self, system: &SystemAppearance, dark: bool) -> COLORREF {
        if self != Self::Solid {
            return COLORREF(0);
        }
        if system.high_contrast {
            // SAFETY: COLOR_WINDOW is a valid system color and has no pointer arguments.
            return COLORREF(unsafe { GetSysColor(COLOR_WINDOW) });
        }
        COLORREF(if dark { 0x0020_2020 } else { 0x00fa_fafa })
    }
}

pub fn enable_host_backdrop(hwnd: HWND, enabled: bool) -> bool {
    attribute(hwnd, DWMWA_USE_HOSTBACKDROPBRUSH, &(enabled as i32)).is_ok()
}

fn attribute<T>(hwnd: HWND, key: DWMWINDOWATTRIBUTE, value: &T) -> windows::core::Result<()> {
    // SAFETY: Each caller pairs the specific attribute with its declared scalar type.
    unsafe { DwmSetWindowAttribute(hwnd, key, (value as *const T).cast(), size_of::<T>() as u32) }
}

fn extend_frame(hwnd: HWND, glass: bool) {
    let margins = if glass {
        MARGINS {
            cxLeftWidth: -1,
            cxRightWidth: -1,
            cyTopHeight: -1,
            cyBottomHeight: -1,
        }
    } else {
        MARGINS::default()
    };
    // SAFETY: Margins are initialized and valid for the call.
    let _ = unsafe { DwmExtendFrameIntoClientArea(hwnd, &margins) };
}

#[repr(C)]
struct AccentPolicy {
    state: i32,
    flags: u32,
    color: u32,
    animation_id: u32,
}

#[repr(C)]
struct CompositionAttribute {
    kind: i32,
    data: *const c_void,
    size: usize,
}

fn set_accent(hwnd: HWND, state: i32, dark: bool) -> bool {
    type SetAttribute = unsafe extern "system" fn(HWND, *const CompositionAttribute) -> BOOL;
    // SAFETY: User32 is already loaded by the normal Win32 window APIs.
    let Ok(user32) = (unsafe { GetModuleHandleW(w!("user32.dll")) }) else {
        return false;
    };
    // SAFETY: Symbol presence and return value are treated as runtime capability checks.
    let Some(proc) = (unsafe { GetProcAddress(user32, s!("SetWindowCompositionAttribute")) })
    else {
        return false;
    };
    // SAFETY: The export takes HWND and a pointer to the repr(C) attribute, and returns BOOL.
    let set =
        unsafe { std::mem::transmute::<unsafe extern "system" fn() -> isize, SetAttribute>(proc) };
    let accent = AccentPolicy {
        state,
        flags: 0,
        color: if dark { 0xcc20_2020 } else { 0xccfa_fafa },
        animation_id: 0,
    };
    let attribute = CompositionAttribute {
        kind: 19, // WCA_ACCENT_POLICY
        data: (&accent as *const AccentPolicy).cast(),
        size: size_of::<AccentPolicy>(),
    };
    // SAFETY: Both attribute and policy storage remain live for the synchronous call.
    unsafe { set(hwnd, &attribute).as_bool() }
}
