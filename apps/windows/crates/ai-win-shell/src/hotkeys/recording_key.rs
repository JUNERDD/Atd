use ai_win_core::hotkeys::{Accelerator, Modifier};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetKeyNameTextW, MAPVK_VK_TO_VSC_EX, MapVirtualKeyW,
};

pub(in crate::capabilities::surfaces) fn label(accelerator: Accelerator) -> Option<String> {
    let modifier = |key| match key {
        Modifier::Alt => "Alt",
        Modifier::Control => "Ctrl",
        Modifier::Shift => "Shift",
        Modifier::Win => "Win",
    };
    let Accelerator::Chord(chord) = accelerator else {
        let Accelerator::DoubleTap(key) = accelerator else {
            return None;
        };
        return Some(format!("{} {}", modifier(key), modifier(key)));
    };
    let mut parts: Vec<String> = [
        Modifier::Control,
        Modifier::Alt,
        Modifier::Shift,
        Modifier::Win,
    ]
    .into_iter()
    .filter(|key| chord.modifiers & key.mask() != 0)
    .map(|key| modifier(key).to_owned())
    .collect();
    // SAFETY: This lookup maps only the accepted, registered virtual key, with no buffer.
    let scancode = unsafe { MapVirtualKeyW(chord.vk.into(), MAPVK_VK_TO_VSC_EX) };
    if scancode == 0 {
        return None;
    }
    let extended = u32::from(scancode > 0xff) << 24;
    let mut name = [0; 48];
    // SAFETY: The scan code is a validated value from the system and the UTF-16 buffer is writable.
    let length = unsafe { GetKeyNameTextW(((scancode & 0xff) << 16 | extended) as i32, &mut name) };
    let length = usize::try_from(length).ok()?.min(name.len());
    if length == 0 {
        return None;
    }
    parts.push(String::from_utf16_lossy(&name[..length]));
    Some(parts.join("+"))
}
