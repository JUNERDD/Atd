use super::idle_policy::idle_seconds;
use windows::Win32::{
    System::SystemInformation::GetTickCount64,
    UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO},
};

pub fn sample() -> Option<f64> {
    let mut input = LASTINPUTINFO {
        cbSize: size_of::<LASTINPUTINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: GetLastInputInfo writes to initialized, correctly sized storage.
    unsafe {
        GetLastInputInfo(&mut input)
            .as_bool()
            .then(|| idle_seconds(GetTickCount64(), input.dwTime))
    }
}
