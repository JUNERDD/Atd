use windows::{
    Win32::{Foundation::*, UI::WindowsAndMessaging::*},
    core::HSTRING,
};

const LIST: i32 = 101;

// Standard DLGTEMPLATE with system controls and a per-dialog font. All DLGTEMPLATEITEMs
// start on DWORD boundaries; the Vec<u32> also aligns the template for the dialog manager.
struct Template(Vec<u16>);
impl Template {
    fn dword(&mut self, v: u32) {
        self.0.extend([v as u16, (v >> 16) as u16]);
    }
    fn text(&mut self, s: &str) {
        self.0.extend(s.encode_utf16());
        self.0.push(0);
    }
    fn item(&mut self, rect: [u16; 4], id: u16, class: u16, style: u32, text: &str) {
        if !self.0.len().is_multiple_of(2) {
            self.0.push(0);
        }
        self.dword(WS_VISIBLE.0 | WS_CHILD.0 | style);
        self.dword(0);
        self.0.extend(rect);
        self.0.extend([id, 0xffff, class]);
        self.text(text);
        self.0.push(0);
    }
    fn build(title: &str, message: &str) -> Vec<u32> {
        let mut t = Self(vec![]);
        t.dword(
            WS_POPUP.0
                | WS_CAPTION.0
                | WS_SYSMENU.0
                | (DS_CENTER | DS_MODALFRAME | DS_SETFONT) as u32,
        );
        t.dword(0);
        t.0.extend([4, 0, 0, 320, 184, 0, 0]);
        t.text(title);
        t.0.push(9);
        t.text("Segoe UI");
        t.item([8, 6, 304, 55], 0xffff, 0x82, 0x80, message); // STATIC, SS_NOPREFIX
        t.item(
            [8, 64, 304, 89],
            LIST as u16,
            0x83,
            WS_BORDER.0 | WS_TABSTOP.0 | WS_VSCROLL.0 | LBS_NOTIFY as u32,
            "",
        );
        t.item(
            [194, 160, 56, 16],
            IDOK.0 as u16,
            0x80,
            WS_TABSTOP.0,
            "Allow",
        );
        t.item(
            [256, 160, 56, 16],
            IDCANCEL.0 as u16,
            0x80,
            WS_TABSTOP.0 | BS_DEFPUSHBUTTON as u32,
            "Cancel",
        );
        t.0.chunks(2)
            .map(|w| u32::from(w[0]) | (u32::from(w.get(1).copied().unwrap_or(0)) << 16))
            .collect()
    }
}

struct State<'a> {
    choices: &'a [String],
    stop: &'a dyn Fn() -> bool,
}
unsafe extern "system" fn dialog(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> isize {
    // SAFETY: DialogBoxIndirectParamW keeps the state and all strings alive throughout its modal loop.
    unsafe {
        if msg == WM_INITDIALOG {
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, l.0);
            let state = &*(l.0 as *const State<'_>);
            for choice in state.choices {
                let text = HSTRING::from(choice);
                if SendDlgItemMessageW(
                    hwnd,
                    LIST,
                    LB_ADDSTRING,
                    WPARAM(0),
                    LPARAM(text.as_ptr() as isize),
                )
                .0 < 0
                {
                    let _ = EndDialog(hwnd, 0);
                    return 1;
                }
            }
            if state.choices.len() == 1 {
                SendDlgItemMessageW(hwnd, LIST, LB_SETCURSEL, WPARAM(0), LPARAM(0));
            }
            if SetTimer(Some(hwnd), 1, 100, None) == 0 {
                let _ = EndDialog(hwnd, 0);
            }
            return 1;
        }
        let Some(s) = (GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const State<'_>).as_ref() else {
            return 0;
        };
        if msg == WM_CLOSE
            || (msg == WM_TIMER && (s.stop)())
            || (msg == WM_COMMAND && w.0 as u16 == IDCANCEL.0 as u16)
        {
            let _ = EndDialog(hwnd, 0);
            return 1;
        }
        if msg == WM_COMMAND && w.0 as u16 == IDOK.0 as u16 {
            let selected = SendDlgItemMessageW(hwnd, LIST, LB_GETCURSEL, WPARAM(0), LPARAM(0)).0;
            if (s.stop)() {
                let _ = EndDialog(hwnd, 0);
            } else if usize::try_from(selected).is_ok_and(|i| i < s.choices.len()) {
                let _ = EndDialog(hwnd, selected + 1);
            }
            return 1;
        }
        0
    }
}

pub(super) fn choose(
    owner: HWND,
    title: &str,
    message: &str,
    choices: &[String],
    stop: &dyn Fn() -> bool,
) -> Option<usize> {
    // SAFETY: the calling worker owns this modal loop; only an existing visible native owner is used.
    let owner_visible = unsafe { IsWindowVisible(owner) }.as_bool();
    if owner.is_invalid() || choices.is_empty() || choices.len() > 256 || stop() || !owner_visible {
        return None;
    }
    let template = Template::build(title, message);
    let state = State { choices, stop };
    // SAFETY: both the aligned, terminated dialog resource and callback state outlive the invocation.
    let result = unsafe {
        DialogBoxIndirectParamW(
            None,
            template.as_ptr().cast(),
            Some(owner),
            Some(dialog),
            LPARAM((&raw const state) as isize),
        )
    };
    let selected = usize::try_from(result).ok()?.checked_sub(1)?;
    (selected < choices.len() && !stop()).then_some(selected)
}
