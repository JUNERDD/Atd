use std::mem::size_of;

use sha2::{Digest, Sha256};
use windows::{
    Win32::{
        Foundation::{HWND, RECT},
        UI::{
            Shell::{
                NIF_GUID, NIF_ICON, NIF_MESSAGE, NIF_SHOWTIP, NIF_TIP, NIM_ADD, NIM_DELETE,
                NIM_MODIFY, NIM_SETFOCUS, NIM_SETVERSION, NOTIFYICON_VERSION_4, NOTIFYICONDATAW,
                NOTIFYICONDATAW_0, NOTIFYICONIDENTIFIER, Shell_NotifyIconGetRect,
                Shell_NotifyIconW,
            },
            WindowsAndMessaging::HICON,
        },
    },
    core::GUID,
};

use super::{
    icon::{Appearance, Icon, Mark},
    model::tooltip,
    window::CALLBACK,
};

pub(super) const MAIN_ID: u16 = 1;
const BRANCH: &str = if cfg!(debug_assertions) {
    "atd-development"
} else {
    "atd-release"
};

pub(super) struct Indicator {
    hwnd: HWND,
    id: u16,
    guid: GUID,
    painted: Option<(Mark, Appearance, String)>,
    icon: Option<Icon>,
}

impl Indicator {
    pub(super) fn new(hwnd: HWND, id: u16, identity: Option<&str>) -> Self {
        let mut digest = Sha256::new();
        digest.update(BRANCH.as_bytes());
        digest.update(if let Some(id) = identity {
            format!(":plugin:{id}")
        } else {
            ":main".into()
        });
        let bytes: [u8; 16] = digest.finalize()[..16].try_into().unwrap();
        Self {
            hwnd,
            id,
            guid: GUID::from_u128(u128::from_be_bytes(bytes)),
            painted: None,
            icon: None,
        }
    }

    pub(super) fn id(&self) -> u16 {
        self.id
    }

    pub(super) fn synchronize(
        &mut self,
        mark: Mark,
        appearance: Appearance,
        tip: &str,
        refresh: bool,
    ) -> bool {
        let entry = (mark, appearance, tip.to_owned());
        if !refresh && self.painted.as_ref() == Some(&entry) {
            return true;
        }
        let Ok(icon) = Icon::draw(mark, appearance) else {
            return false;
        };
        let mut data = self.message(icon.0);
        data.uFlags = NIF_GUID | NIF_ICON | NIF_TIP | NIF_SHOWTIP | NIF_MESSAGE;
        data.szTip = tooltip(tip);
        // SAFETY: The structure and owned icon handle stay live throughout the Shell calls. New
        // entries only accept the documented version-4 callback layout.
        unsafe {
            let modified = self.painted.is_some() && Shell_NotifyIconW(NIM_MODIFY, &data).as_bool();
            if !modified && !Shell_NotifyIconW(NIM_ADD, &data).as_bool() {
                self.painted = None;
                return false;
            }
            if !modified && !Shell_NotifyIconW(NIM_SETVERSION, &data).as_bool() {
                let _ = Shell_NotifyIconW(NIM_DELETE, &data);
                self.painted = None;
                return false;
            }
        }
        self.painted = Some(entry);
        self.icon = Some(icon);
        true
    }

    fn message(&self, icon: HICON) -> NOTIFYICONDATAW {
        NOTIFYICONDATAW {
            cbSize: size_of::<NOTIFYICONDATAW>() as u32,
            hWnd: self.hwnd,
            uID: u32::from(self.id),
            uFlags: NIF_GUID,
            uCallbackMessage: CALLBACK,
            hIcon: icon,
            guidItem: self.guid,
            Anonymous: NOTIFYICONDATAW_0 {
                uVersion: NOTIFYICON_VERSION_4,
            },
            ..Default::default()
        }
    }

    pub(super) fn rect(&self) -> Option<RECT> {
        let request = NOTIFYICONIDENTIFIER {
            cbSize: size_of::<NOTIFYICONIDENTIFIER>() as u32,
            hWnd: self.hwnd,
            uID: u32::from(self.id),
            guidItem: self.guid,
        };
        // SAFETY: The identifier describes a notification icon owned by this HWND.
        unsafe { Shell_NotifyIconGetRect(&request) }.ok()
    }

    pub(super) fn regain_focus(&self) {
        // SAFETY: Focus is returned to the owned notification area icon after the menu closed.
        let _ = unsafe { Shell_NotifyIconW(NIM_SETFOCUS, &self.message(HICON::default())) };
    }
}

impl Drop for Indicator {
    fn drop(&mut self) {
        // SAFETY: The tray HWND outlives each of its indicators, which is deleted before its HICON.
        let _ = unsafe { Shell_NotifyIconW(NIM_DELETE, &self.message(HICON::default())) };
    }
}
