use ai_win_core::localization::Locale;
use windows::{
    Win32::{
        Foundation::{HWND, LPARAM, POINT, WPARAM},
        UI::WindowsAndMessaging::{
            AppendMenuW, CreatePopupMenu, DestroyMenu, GetCursorPos, HMENU, MENU_ITEM_FLAGS,
            MF_GRAYED, MF_POPUP, MF_SEPARATOR, MF_STRING, PostMessageW, SetForegroundWindow,
            TPM_BOTTOMALIGN, TPM_NONOTIFY, TPM_RETURNCMD, TPM_RIGHTBUTTON, TrackPopupMenu, WM_NULL,
        },
    },
    core::HSTRING,
};

use super::{
    indicator::Indicator,
    runtimes::{Operation, Runtime},
};

pub(super) enum MenuAction {
    Show,
    Hide,
    Settings,
    Welcome,
    Activity,
    MiniPanel,
    Tips,
    RestartService,
    Diagnostics,
    Quit,
    PluginSettings(String),
    Runtime(String, Operation),
}

pub(super) struct Options<'a> {
    pub locale: Locale,
    pub visible: bool,
    pub tips: bool,
    pub activity: bool,
    pub mini_shown: Option<bool>,
    pub dev_hint: bool,
    pub runtimes: &'a [Runtime],
}

struct Menu(HMENU);

impl Menu {
    fn create() -> windows::core::Result<Self> {
        // SAFETY: The returned menu belongs to the current STA until appended or destroyed.
        unsafe { CreatePopupMenu().map(Self) }
    }

    fn append(&self, flags: MENU_ITEM_FLAGS, id: usize, title: &str) -> windows::core::Result<()> {
        let text: String = title
            .chars()
            .filter(|ch| !ch.is_control())
            .flat_map(|ch| [ch, if ch == '&' { '&' } else { '\0' }])
            .filter(|ch| *ch != '\0')
            .collect();
        // SAFETY: menu is live and Win32 copies the terminated contents.
        unsafe { AppendMenuW(self.0, flags, id, &HSTRING::from(text)) }
    }

    fn child(&self, title: &str, child: Menu) -> windows::core::Result<()> {
        self.append(MF_POPUP | MF_STRING, child.0.0 as usize, title)?;
        std::mem::forget(child);
        Ok(())
    }
}

impl Drop for Menu {
    fn drop(&mut self) {
        // SAFETY: The root menu or unmounted child is still owned here and destroyed once.
        let _ = unsafe { DestroyMenu(self.0) };
    }
}

pub(super) fn choose(owner: HWND, icon: &Indicator, options: Options<'_>) -> Option<MenuAction> {
    let menu = Menu::create().ok()?;
    let actions = fill(&menu, options).ok()?;
    let mut point = POINT::default();
    if let Some(rect) = icon.rect() {
        point.x = rect.left;
        point.y = rect.top;
    } else {
        // SAFETY: Win32 writes one POINT.
        let _ = unsafe { GetCursorPos(&mut point) };
    }
    // SAFETY: Both handles belong to this STA. TPM_RETURNCMD returns only a numeric menu ID.
    let selected = unsafe {
        let _ = SetForegroundWindow(owner);
        let selected = TrackPopupMenu(
            menu.0,
            TPM_RETURNCMD | TPM_NONOTIFY | TPM_BOTTOMALIGN | TPM_RIGHTBUTTON,
            point.x,
            point.y,
            None,
            owner,
            None,
        );
        let _ = PostMessageW(Some(owner), WM_NULL, WPARAM(0), LPARAM(0));
        selected.0 as usize
    };
    icon.regain_focus();
    actions
        .into_iter()
        .enumerate()
        .find_map(|(i, action)| (selected == i + 1).then_some(action))
}

fn fill(menu: &Menu, options: Options<'_>) -> windows::core::Result<Vec<MenuAction>> {
    use MenuAction::*;
    let label = |key| options.locale.text(key).unwrap_or("");
    let mut actions = Vec::new();
    if options.dev_hint {
        menu.append(MF_GRAYED, 0, label("menu.developmentHint"))?;
        menu.append(MF_SEPARATOR, 0, "")?;
    }
    if !options.runtimes.is_empty() {
        menu.append(MF_GRAYED, 0, label("pluginRuntime.menu.header"))?;
        for runtime in options.runtimes {
            let submenu = Menu::create()?;
            let state = label(match runtime.state.as_str() {
                "failed" => "pluginRuntime.menu.failed",
                "starting" => "pluginRuntime.menu.starting",
                "stopping" => "pluginRuntime.menu.stopping",
                _ => "pluginRuntime.menu.running",
            });
            if let Some(reason) = &runtime.reason {
                submenu.append(MF_GRAYED, 0, reason)?;
            }
            if runtime.state == "failed" {
                add(
                    &submenu,
                    &mut actions,
                    label("pluginRuntime.menu.startAgain"),
                    Runtime(runtime.plugin.clone(), Operation::Restart),
                    true,
                )?;
            } else {
                add(
                    &submenu,
                    &mut actions,
                    label("pluginRuntime.menu.stop"),
                    Runtime(runtime.plugin.clone(), Operation::Stop),
                    runtime.state != "stopping",
                )?;
                add(
                    &submenu,
                    &mut actions,
                    label("pluginRuntime.menu.restart"),
                    Runtime(runtime.plugin.clone(), Operation::Restart),
                    runtime.state == "running",
                )?;
            }
            submenu.append(MF_SEPARATOR, 0, "")?;
            add(
                &submenu,
                &mut actions,
                label("pluginRuntime.menu.showInSettings"),
                PluginSettings(runtime.plugin.clone()),
                true,
            )?;
            menu.child(&format!("{} · {state}", runtime.name), submenu)?;
        }
        menu.append(MF_SEPARATOR, 0, "")?;
    }
    for (key, action, enabled) in [
        ("menu.showPanel", Show, !options.visible),
        ("menu.hidePanel", Hide, options.visible),
        ("menu.settings", Settings, true),
        ("menu.onboarding", Welcome, true),
    ] {
        add(menu, &mut actions, label(key), action, enabled)?;
    }
    if let Some(shown) = options.mini_shown {
        let flags = if shown {
            MF_STRING | windows::Win32::UI::WindowsAndMessaging::MF_CHECKED
        } else {
            MF_STRING
        };
        menu.append(flags, actions.len() + 1, label("menu.showMiniPanel"))?;
        actions.push(MiniPanel);
    }
    if options.activity {
        add(
            menu,
            &mut actions,
            label("taskActivity.title"),
            Activity,
            true,
        )?;
    }
    if options.tips {
        add(menu, &mut actions, label("menu.panelModals"), Tips, true)?;
    }
    menu.append(MF_SEPARATOR, 0, "")?;
    add(
        menu,
        &mut actions,
        label("menu.restartService"),
        RestartService,
        !cfg!(debug_assertions),
    )?;
    let diagnostics = match options.locale {
        Locale::English => "Diagnostics Settings…",
        Locale::SimplifiedChinese => "诊断设置…",
    };
    add(menu, &mut actions, diagnostics, Diagnostics, true)?;
    menu.append(MF_SEPARATOR, 0, "")?;
    add(menu, &mut actions, label("menu.quit"), Quit, true)?;
    Ok(actions)
}

fn add(
    menu: &Menu,
    actions: &mut Vec<MenuAction>,
    title: &str,
    action: MenuAction,
    enabled: bool,
) -> windows::core::Result<()> {
    let flag = if enabled {
        MF_STRING
    } else {
        MF_STRING | MF_GRAYED
    };
    menu.append(flag, actions.len() + 1, title)?;
    actions.push(action);
    Ok(())
}
