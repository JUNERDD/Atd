use super::super::process::local_process;
use super::Application;
use ai_win_driver_kit::DriverTarget;
use ai_win_platform::identity::HeldProcess;
use std::{
    os::windows::io::{FromRawHandle, OwnedHandle},
    path::PathBuf,
};
use windows::{
    Win32::{
        Foundation::*, Storage::Packaging::Appx::GetApplicationUserModelId, System::Threading::*,
        UI::WindowsAndMessaging::*,
    },
    core::{BOOL, PWSTR},
};

pub(crate) struct Window {
    pub target: DriverTarget,
    pub path: PathBuf,
    pub start: u64,
    pub title: String,
    process: HeldProcess,
    marker: Option<super::window_marker::Marker>,
}
impl Window {
    pub fn property(&self) -> Option<&str> {
        self.marker.as_ref().map(|m| m.name())
    }
    pub fn visual_guard(&self) -> Option<impl Fn() -> bool + Send + Sync + 'static> {
        self.marker.as_ref().map(|m| m.visual_guard())
    }
    pub fn current(&self) -> bool {
        let hwnd = HWND(self.target.window_id as usize as *mut _);
        let mut pid = 0;
        // SAFETY: querying a stale HWND is harmless. The original process handle remains held.
        unsafe {
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            pid == self.target.pid
                && IsWindowVisible(hwnd).as_bool()
                && !IsIconic(hwnd).as_bool()
                && self.process.ensure_live().is_ok()
                && self.marker.as_ref().is_none_or(|marker| marker.current())
        }
    }
}

pub(in super::super) fn windows(app: &Application) -> Vec<Window> {
    enumerate(app, false)
}

pub(in super::super) fn selectable(app: &Application) -> Vec<Window> {
    enumerate(app, true)
}

fn enumerate(app: &Application, mark: bool) -> Vec<Window> {
    struct Search<'a> {
        app: &'a Application,
        mark: bool,
        out: Vec<Window>,
    }
    unsafe extern "system" fn visit(hwnd: HWND, data: LPARAM) -> BOOL {
        // SAFETY: EnumWindows calls synchronously with our Search pointer and a live HWND.
        unsafe {
            let search = &mut *(data.0 as *mut Search<'_>);
            if IsWindowVisible(hwnd).as_bool()
                && !IsIconic(hwnd).as_bool()
                && GetWindow(hwnd, GW_OWNER).is_err()
                && let Some(w) = window(hwnd, search.app, search.mark)
            {
                search.out.push(w)
            }
            BOOL::from(search.out.len() < 32)
        }
    }
    let mut search = Search {
        app,
        mark,
        out: Vec::new(),
    };
    // SAFETY: search and all its fields outlive every synchronous callback.
    unsafe {
        let _ = EnumWindows(Some(visit), LPARAM((&raw mut search) as isize));
    }
    search.out
}

fn window(hwnd: HWND, app: &Application, mark: bool) -> Option<Window> {
    // SAFETY: all output buffers are bounded; handles are held until the selected target is dropped.
    unsafe {
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == GetCurrentProcessId() {
            return None;
        }
        let process = local_process(pid).ok()?;
        let path = super::catalog::executable(&process.path)?;
        if let Some(wanted) = &app.path {
            if &path != wanted {
                return None;
            }
        } else {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let _handle = OwnedHandle::from_raw_handle(handle.0);
            let mut n = 256;
            let mut id = [0u16; 256];
            GetApplicationUserModelId(handle, &mut n, Some(PWSTR(id.as_mut_ptr())))
                .ok()
                .ok()?;
            if n < 1 || String::from_utf16(&id[..(n as usize).checked_sub(1)?]).ok()? != app.id {
                return None;
            }
        }
        let marker = if mark {
            Some(super::window_marker::Marker::attach(hwnd)?)
        } else {
            None
        };
        let mut current_pid = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut current_pid));
        if current_pid != pid {
            return None;
        }
        process.ensure_live().ok()?;
        let mut title = [0u16; 256];
        let n = GetWindowTextW(hwnd, &mut title);
        if n <= 0 {
            return None;
        }
        Some(Window {
            target: DriverTarget {
                pid,
                window_id: hwnd.0 as usize as i64,
            },
            start: process.created,
            path,
            title: String::from_utf16_lossy(&title[..n as usize]),
            process,
            marker,
        })
    }
}
