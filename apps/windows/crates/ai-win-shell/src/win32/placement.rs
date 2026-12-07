use super::dpi_geometry::{self, PanelOffset, Placement, Rect, Size};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    mem::size_of,
    path::{Path, PathBuf},
};
use windows::{
    Win32::{
        Devices::Display::*,
        Foundation::{ERROR_INSUFFICIENT_BUFFER, HWND, LPARAM, POINT, RECT},
        Graphics::Gdi::*,
        UI::{
            HiDpi::{GetDpiForMonitor, GetDpiForWindow, MDT_EFFECTIVE_DPI},
            WindowsAndMessaging::{GetCursorPos, GetWindowRect},
        },
    },
    core::BOOL,
};

#[derive(Debug)]
pub struct Monitor {
    pub work: Rect,
    pub screen: Rect,
    pub dpi: u32,
    device_name: String,
}

impl Monitor {
    pub fn under_cursor() -> Option<Self> {
        let mut point = POINT::default();
        // SAFETY: Output is writable, and MonitorFromPoint accepts signed desktop coordinates.
        unsafe {
            GetCursorPos(&mut point).ok();
            Self::read(MonitorFromPoint(point, MONITOR_DEFAULTTOPRIMARY), None)
        }
    }

    pub fn of_window(hwnd: HWND) -> Option<Self> {
        // SAFETY: Caller supplies a live HWND. Returned HMONITOR is consumed synchronously.
        unsafe {
            Self::read(
                MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST),
                Some(hwnd),
            )
        }
    }

    pub(crate) fn at_point(point: POINT) -> Option<Self> {
        // SAFETY: Win32 accepts signed physical coordinates on a mixed-DPI desktop.
        Self::read(
            unsafe { MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST) },
            None,
        )
    }

    pub(crate) fn key(&self) -> Option<String> {
        self.id()
            .or_else(|| (!self.device_name.is_empty()).then(|| self.device_name.clone()))
    }

    pub(crate) fn find_by_key(key: &str) -> Option<Self> {
        struct Search<'a> {
            key: &'a str,
            found: Option<Monitor>,
        }
        let mut search = Search { key, found: None };
        unsafe extern "system" fn visit(
            handle: HMONITOR,
            _: HDC,
            _: *mut RECT,
            data: LPARAM,
        ) -> BOOL {
            // SAFETY: EnumDisplayMonitors borrows Search synchronously for this call only.
            let search = unsafe { &mut *(data.0 as *mut Search<'_>) };
            if let Some(monitor) = Monitor::read(handle, None)
                && (monitor.id().as_deref() == Some(search.key)
                    || monitor.device_name.eq_ignore_ascii_case(search.key))
            {
                search.found = Some(monitor);
                return BOOL(0);
            }
            BOOL(1)
        }
        // SAFETY: The callback borrows this writable stack slot only until enumeration returns.
        unsafe {
            let _ = EnumDisplayMonitors(
                None,
                None,
                Some(visit),
                LPARAM(std::ptr::from_mut(&mut search) as isize),
            );
        }
        search.found
    }

    #[cfg(test)]
    pub(crate) fn for_test(work: Rect, dpi: u32, device_name: String) -> Self {
        Self {
            work,
            screen: work,
            dpi,
            device_name,
        }
    }

    fn read(handle: HMONITOR, window: Option<HWND>) -> Option<Self> {
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
        let mut x = 96;
        let mut y = 96;
        // SAFETY: MONITORINFOEXW's first field is its MONITORINFO header. cbSize allows Win32 to
        // fill the appended display name. DPI outputs point to live stack variables.
        unsafe {
            if !GetMonitorInfoW(handle, &mut info.monitorInfo).as_bool() {
                return None;
            }
            if let Some(hwnd) = window {
                x = GetDpiForWindow(hwnd);
            } else {
                let _ = GetDpiForMonitor(handle, MDT_EFFECTIVE_DPI, &mut x, &mut y);
            }
        }
        Some(Self {
            work: info.monitorInfo.rcWork.into(),
            screen: info.monitorInfo.rcMonitor.into(),
            dpi: if x == 0 { 96 } else { x },
            device_name: from_fixed_utf16(&info.szDevice),
        })
    }

    fn id(&self) -> Option<String> {
        active_paths()?
            .into_iter()
            .filter_map(|path| device_path(path, &self.device_name))
            .min()
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Preferences {
    placement: Placement,
    size: Option<Size>,
    locations: BTreeMap<String, PanelOffset>,
    pinned: bool,
}

#[derive(Debug)]
pub struct PanelPreferences {
    file: PathBuf,
    prefs: Preferences,
}

impl PanelPreferences {
    pub fn load(data_dir: &Path) -> Self {
        let file = data_dir.join("window-placement.json");
        let prefs = fs::read(&file)
            .ok()
            .and_then(|contents| serde_json::from_slice(&contents).ok())
            .unwrap_or_default();
        Self { file, prefs }
    }

    pub fn placement(&self) -> Placement {
        self.prefs.placement
    }

    pub fn pinned(&self) -> bool {
        self.prefs.pinned
    }

    pub fn set_placement(&mut self, placement: Placement) -> Result<(), String> {
        self.update(|prefs| prefs.placement = placement)
    }

    pub fn set_pinned(&mut self, pinned: bool) -> Result<(), String> {
        self.update(|prefs| prefs.pinned = pinned)
    }

    pub fn frame(&self, monitor: &Monitor, initial: Size, minimum: Size) -> Rect {
        let saved = (self.prefs.placement == Placement::LastPosition)
            .then(|| monitor.id())
            .flatten()
            .and_then(|key| self.prefs.locations.get(&key).copied());
        dpi_geometry::frame(
            monitor.work,
            monitor.dpi,
            self.prefs.size.unwrap_or(initial),
            minimum,
            self.prefs.placement,
            saved,
        )
    }

    pub fn remember(&mut self, hwnd: HWND) -> Result<(), String> {
        let Some(monitor) = Monitor::of_window(hwnd) else {
            return Ok(());
        };
        let mut bounds = RECT::default();
        // SAFETY: The current window is alive and bounds is writable.
        unsafe { GetWindowRect(hwnd, &mut bounds) }.map_err(|error| error.to_string())?;
        let frame = bounds.into();
        let offset = dpi_geometry::offset(monitor.work, frame, monitor.dpi);
        let id = monitor.id();
        self.update(|prefs| {
            prefs.size = Some(Size::new(
                dpi_geometry::dips(frame.width, monitor.dpi),
                dpi_geometry::dips(frame.height, monitor.dpi),
            ));
            if let Some(id) = id {
                if prefs.locations.len() >= 64 && !prefs.locations.contains_key(&id) {
                    prefs.locations.pop_first();
                }
                prefs.locations.insert(id, offset);
            }
        })
    }

    fn update(&mut self, change: impl FnOnce(&mut Preferences)) -> Result<(), String> {
        let mut next = self.prefs.clone();
        change(&mut next);
        let contents = serde_json::to_vec(&next).map_err(|error| error.to_string())?;
        replace(&self.file, &contents)?;
        self.prefs = next;
        Ok(())
    }
}

fn replace(target: &Path, contents: &[u8]) -> Result<(), String> {
    let directory = target.parent().ok_or("Invalid window preferences path.")?;
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let mut temporary =
        tempfile::NamedTempFile::new_in(directory).map_err(|error| error.to_string())?;
    temporary
        .write_all(contents)
        .map_err(|error| error.to_string())?;
    temporary
        .as_file()
        .sync_all()
        .map_err(|error| error.to_string())?;
    temporary
        .persist(target)
        .map_err(|error| error.error.to_string())?;
    Ok(())
}

fn active_paths() -> Option<Vec<DISPLAYCONFIG_PATH_INFO>> {
    for _ in 0..3 {
        let (mut paths, mut modes) = (0, 0);
        // SAFETY: Sizes are writable; flags query only connected monitor paths.
        unsafe { GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut paths, &mut modes) }
            .ok()
            .ok()?;
        if paths == 0 || modes == 0 {
            return None;
        }
        let mut path_info = vec![DISPLAYCONFIG_PATH_INFO::default(); paths as usize];
        let mut mode_info = vec![DISPLAYCONFIG_MODE_INFO::default(); modes as usize];
        // SAFETY: Output arrays are initialized for the entire respective requested sizes.
        let status = unsafe {
            QueryDisplayConfig(
                QDC_ONLY_ACTIVE_PATHS,
                &mut paths,
                path_info.as_mut_ptr(),
                &mut modes,
                mode_info.as_mut_ptr(),
                None,
            )
        };
        if status == ERROR_INSUFFICIENT_BUFFER {
            // The display topology changed between the size query and enumeration.
            continue;
        }
        status.ok().ok()?;
        path_info.truncate(paths as usize);
        return Some(path_info);
    }
    None
}

fn device_path(path: DISPLAYCONFIG_PATH_INFO, gdi_device: &str) -> Option<String> {
    let mut source = DISPLAYCONFIG_SOURCE_DEVICE_NAME {
        header: DISPLAYCONFIG_DEVICE_INFO_HEADER {
            r#type: DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,
            size: size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>() as u32,
            adapterId: path.sourceInfo.adapterId,
            id: path.sourceInfo.id,
        },
        ..Default::default()
    };
    // SAFETY: Each source/target structure's first field is the header, whose size and type
    // describe the full initialized storage exactly.
    if unsafe { DisplayConfigGetDeviceInfo(&mut source.header) } != 0
        || !gdi_device.eq_ignore_ascii_case(&from_fixed_utf16(&source.viewGdiDeviceName))
    {
        return None;
    }
    let mut target = DISPLAYCONFIG_TARGET_DEVICE_NAME {
        header: DISPLAYCONFIG_DEVICE_INFO_HEADER {
            r#type: DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME,
            size: size_of::<DISPLAYCONFIG_TARGET_DEVICE_NAME>() as u32,
            adapterId: path.targetInfo.adapterId,
            id: path.targetInfo.id,
        },
        ..Default::default()
    };
    // SAFETY: The initialized target is a full DISPLAYCONFIG_TARGET_DEVICE_NAME.
    if unsafe { DisplayConfigGetDeviceInfo(&mut target.header) } != 0 {
        return None;
    }
    let key = from_fixed_utf16(&target.monitorDevicePath).to_ascii_lowercase();
    (!key.is_empty()).then_some(key)
}

fn from_fixed_utf16(chars: &[u16]) -> String {
    let end = chars
        .iter()
        .position(|value| *value == 0)
        .unwrap_or(chars.len());
    String::from_utf16_lossy(&chars[..end])
}
