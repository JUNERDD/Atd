use super::{
    pins_model::{Face, catalog},
    sync_controller::Data,
};
use ai_win_core::{bridge::generated::widgets::WidgetFamily, localization::Locale};
use windows::{
    Win32::{
        Foundation::{HWND, POINT},
        UI::WindowsAndMessaging::*,
    },
    core::{HSTRING, PCWSTR},
};

pub enum Choice {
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

pub fn pick(owner: HWND, point: POINT, data: &Data, app: &str, locale: Locale) -> Option<Choice> {
    let copy = |key| locale.text(key).unwrap_or_default();
    let mut rows = vec![
        (copy("commandProgress.open").to_owned(), Choice::Open),
        (copy("pin.menu.appIcon").to_owned(), Choice::Tile),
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
                    Choice::Widget(Face {
                        widget_id: widget.id.clone(),
                        family,
                    }),
                ));
            }
        }
    }
    rows.push((copy("pin.menu.remove").to_owned(), Choice::Remove));
    // SAFETY: The HWND belongs to our live desktop card and all menu strings are copied by Win32.
    let index = unsafe {
        if !IsWindow(Some(owner)).as_bool() {
            return None;
        }
        let menu = Menu(CreatePopupMenu().ok()?);
        for (index, (label, _)) in rows.iter().enumerate() {
            let literal = HSTRING::from(label.replace('&', "&&"));
            AppendMenuW(menu.0, MF_STRING, index + 1, PCWSTR(literal.as_ptr())).ok()?;
        }
        TrackPopupMenu(
            menu.0,
            TPM_RIGHTBUTTON | TPM_NONOTIFY | TPM_RETURNCMD,
            point.x,
            point.y,
            Some(0),
            owner,
            None,
        )
        .0
    };
    let index = usize::try_from(index).ok()?.checked_sub(1)?;
    rows.into_iter().nth(index).map(|(_, choice)| choice)
}
