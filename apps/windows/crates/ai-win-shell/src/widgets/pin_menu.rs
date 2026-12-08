use super::{
    pins_model::{Face, catalog},
    sync_controller::Data,
    z_order,
};
use ai_win_core::{bridge::generated::widgets::WidgetFamily, localization::Locale};
use windows::{
    Win32::{
        Foundation::{CloseHandle, FILETIME, HWND, LPARAM, POINT, WPARAM},
        System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
        UI::WindowsAndMessaging::*,
    },
    core::{HSTRING, PCWSTR},
};

#[derive(Debug)]
pub enum Choice {
    Open(Option<PriorForeground>),
    Tile,
    Widget(Face),
    Remove,
}

enum RowChoice {
    Open,
    Tile,
    Widget(Face),
    Remove,
}

struct Menu(HMENU);
impl Drop for Menu {
    fn drop(&mut self) {
        // SAFETY: This menu was created by Atd and remains on its owning GUI thread.
        let _ = unsafe { DestroyMenu(self.0) };
    }
}

struct NoActivateGuard {
    owner: HWND,
    restore: bool,
}

impl NoActivateGuard {
    fn clear(owner: HWND) -> Self {
        let flag = WS_EX_NOACTIVATE.0 as isize;
        // SAFETY: `owner` was verified as a live window on this STA before menu activation.
        let restore = unsafe {
            let style = GetWindowLongPtrW(owner, GWL_EXSTYLE);
            let had_flag = (style & flag) != 0;
            if had_flag {
                SetWindowLongPtrW(owner, GWL_EXSTYLE, style & !flag);
            }
            had_flag
        };
        Self { owner, restore }
    }
}

impl Drop for NoActivateGuard {
    fn drop(&mut self) {
        // SAFETY: Re-applies WS_EX_NOACTIVATE only when our pin HWND remains live on this STA.
        unsafe {
            if self.restore && IsWindow(Some(self.owner)).as_bool() {
                let style = GetWindowLongPtrW(self.owner, GWL_EXSTYLE);
                SetWindowLongPtrW(
                    self.owner,
                    GWL_EXSTYLE,
                    style | (WS_EX_NOACTIVATE.0 as isize),
                );
            }
        }
    }
}

#[derive(Debug)]
pub struct PriorForeground {
    hwnd: HWND,
    pid: u32,
    thread: u32,
    created: Option<u64>,
}

impl PriorForeground {
    fn capture(owner: HWND) -> Option<Self> {
        // SAFETY: Queries the current foreground HWND and its thread/process identity without mutating it.
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.is_invalid()
                || hwnd == owner
                || !IsWindow(Some(hwnd)).as_bool()
                || (GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_NOACTIVATE.0) != 0
            {
                return None;
            }
            let mut pid = 0;
            let thread = GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if thread == 0 || pid == 0 {
                return None;
            }
            Some(Self {
                hwnd,
                pid,
                thread,
                created: process_stamp(pid),
            })
        }
    }

    pub fn restore(self, owner: HWND) {
        // SAFETY: Hands foreground focus back only when `owner` still holds it and `self.hwnd`
        // still belongs to the same live, visible, non-minimized window, thread, and process.
        unsafe {
            if GetForegroundWindow() != owner
                || !IsWindow(Some(self.hwnd)).as_bool()
                || !IsWindowVisible(self.hwnd).as_bool()
                || IsIconic(self.hwnd).as_bool()
            {
                return;
            }
            let mut current_pid = 0;
            if GetWindowThreadProcessId(self.hwnd, Some(&mut current_pid)) != self.thread
                || current_pid != self.pid
            {
                return;
            }
            if let Some(expected) = self.created
                && process_stamp(self.pid) != Some(expected)
            {
                return;
            }
            let _ = SetForegroundWindow(self.hwnd);
        }
    }
}

fn process_stamp(pid: u32) -> Option<u64> {
    let [mut created, mut exited, mut kernel, mut user] = [FILETIME::default(); 4];
    // SAFETY: Queries process creation time via a query-only handle closed on every path.
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let result = GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user);
        let _ = CloseHandle(process);
        result.ok()?;
    }
    Some((u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
}

pub fn pick(owner: HWND, point: POINT, data: &Data, app: &str, locale: Locale) -> Option<Choice> {
    let copy = |key| locale.text(key).unwrap_or_default();
    let mut rows = vec![
        (copy("commandProgress.open").to_owned(), RowChoice::Open),
        (copy("pin.menu.appIcon").to_owned(), RowChoice::Tile),
    ];
    if let Some(declared) = catalog(data, app) {
        for widget in &declared.widgets.0 {
            for &family in &widget.families.0 {
                let label = match family {
                    WidgetFamily::SystemSmall => copy("pin.size.small"),
                    WidgetFamily::SystemMedium => copy("pin.size.medium"),
                    WidgetFamily::SystemLarge => copy("pin.size.large"),
                };
                rows.push((
                    format!("{} · {label}", widget.title.0),
                    RowChoice::Widget(Face {
                        widget_id: widget.id.clone(),
                        family,
                    }),
                ));
            }
        }
    }
    rows.push((copy("pin.menu.remove").to_owned(), RowChoice::Remove));
    // SAFETY: The HWND belongs to our live desktop card on this STA and all menu strings are copied by Win32.
    let (selected, previous) = unsafe {
        if !IsWindow(Some(owner)).as_bool() {
            return None;
        }
        let menu = Menu(CreatePopupMenu().ok()?);
        for (index, (label, _)) in rows.iter().enumerate() {
            let literal = HSTRING::from(label.replace('&', "&&"));
            AppendMenuW(menu.0, MF_STRING, index + 1, PCWSTR(literal.as_ptr())).ok()?;
        }
        let previous = PriorForeground::capture(owner);
        let guard = NoActivateGuard::clear(owner);
        let activating = z_order::allow_activation(owner);
        let _ = SetForegroundWindow(owner);
        drop(activating);
        if GetForegroundWindow() != owner {
            return None;
        }
        let selected = TrackPopupMenu(
            menu.0,
            TPM_RIGHTBUTTON | TPM_NONOTIFY | TPM_RETURNCMD,
            point.x,
            point.y,
            Some(0),
            owner,
            None,
        )
        .0;
        let _ = PostMessageW(Some(owner), WM_NULL, WPARAM(0), LPARAM(0));
        drop(guard);
        (selected, previous)
    };
    let row = usize::try_from(selected)
        .ok()
        .and_then(|i| i.checked_sub(1))
        .and_then(|i| rows.into_iter().nth(i).map(|(_, choice)| choice));
    match row {
        Some(RowChoice::Open) => Some(Choice::Open(previous)),
        other => {
            if let Some(previous) = previous {
                previous.restore(owner);
            }
            other.map(|choice| match choice {
                RowChoice::Open => unreachable!(),
                RowChoice::Tile => Choice::Tile,
                RowChoice::Widget(face) => Choice::Widget(face),
                RowChoice::Remove => Choice::Remove,
            })
        }
    }
}
