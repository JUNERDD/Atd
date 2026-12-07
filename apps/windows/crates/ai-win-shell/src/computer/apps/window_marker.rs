use super::super::engines::guid as id;
use windows::{
    Win32::{
        Foundation::{HANDLE, HWND},
        UI::WindowsAndMessaging::{GetPropW, IsIconic, IsWindowVisible, RemovePropW, SetPropW},
    },
    core::HSTRING,
};

/// Identifies this window object while the person chooses it and while the driver operates.
/// A replacement window, including one in the same process with a recycled HWND, has a new
/// property list. The value is an inert integer tag. No pointer or handle is shared.
pub(super) struct Marker {
    hwnd: HWND,
    name: String,
    wide: HSTRING,
}

impl Marker {
    pub fn attach(hwnd: HWND) -> Option<Self> {
        let name = format!("Atd.Computer.Selection.{}", id());
        let wide = HSTRING::from(&name);
        // SAFETY: User32 copies the name. The value is never dereferenced.
        unsafe { SetPropW(hwnd, &wide, Some(tag())) }.ok()?;
        Some(Self { hwnd, name, wide })
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn visual_guard(&self) -> impl Fn() -> bool + Send + Sync + 'static {
        let handle = self.hwnd.0.addr();
        let name = self.wide.clone();
        move || {
            let hwnd = HWND(std::ptr::without_provenance_mut(handle));
            // SAFETY: User32 reads the window's own property list. The proof owns no HWND or
            // marker, so destruction, release, or numeric handle reuse invalidates it.
            unsafe {
                IsWindowVisible(hwnd).as_bool()
                    && !IsIconic(hwnd).as_bool()
                    && GetPropW(hwnd, &name) == tag()
            }
        }
    }
    pub fn current(&self) -> bool {
        // SAFETY: A destroyed window or a different object returns a missing property.
        unsafe { GetPropW(self.hwnd, &self.wide) == tag() }
    }
}

fn tag() -> HANDLE {
    HANDLE(std::ptr::without_provenance_mut(1))
}

impl Drop for Marker {
    fn drop(&mut self) {
        if self.current() {
            // SAFETY: Remove only this candidate's uniquely named inert tag.
            unsafe {
                let _ = RemovePropW(self.hwnd, &self.wide);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::{Win32::UI::WindowsAndMessaging::*, core::w};

    #[test]
    fn selection_tag_belongs_to_one_window_and_drops_with_the_candidate() {
        // SAFETY: Both transient STATIC windows belong to this test thread.
        unsafe {
            let window = || {
                CreateWindowExW(
                    WINDOW_EX_STYLE::default(),
                    w!("STATIC"),
                    w!("M6 fixture"),
                    WS_POPUP,
                    0,
                    0,
                    1,
                    1,
                    None,
                    None,
                    None,
                    None,
                )
                .unwrap()
            };
            let first = window();
            let marker = Marker::attach(first).unwrap();
            assert!(marker.current());
            let guard = marker.visual_guard();
            assert!(!guard());
            let _ = ShowWindow(first, SW_SHOWNOACTIVATE);
            assert!(guard());
            let name = marker.wide.clone();
            drop(marker);
            assert!(!guard());
            assert!(GetPropW(first, &name).is_invalid());
            let marker = Marker::attach(first).unwrap();
            DestroyWindow(first).unwrap();
            let second = window();
            assert!(!marker.current());
            assert!(GetPropW(second, &marker.wide).is_invalid());
            DestroyWindow(second).unwrap();
        }
    }
}
