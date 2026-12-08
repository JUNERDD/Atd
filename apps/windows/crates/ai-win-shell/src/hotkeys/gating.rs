use ai_win_core::bridge::generated::native::{
    PANEL_SHORTCUT_ID, RECORD_SHORTCUT_ID, SCREENSHOT_SHORTCUT_ID,
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum HotKeyAdmission {
    Reject,
    AcceptHook,
    AcceptUipiFallback,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct LaunchContext {
    pub desktop_authorized: bool,
    pub target_authorized: bool,
    pub panel_has_keyboard: bool,
    pub selection_wanted: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum LaunchPlan {
    Block,
    ClearSelectionAndDispatch,
    PrepareSelection,
    Dispatch,
}

/// Returns `true` when `shortcut_id` requires an authorized foreground window target
/// (foreign-window command shortcuts). Shell-global actions (panel toggle, screenshot,
/// screen recording) remain available over empty, elevated, protected, or password focus.
pub(crate) fn requires_target_authorization(shortcut_id: &str) -> bool {
    !matches!(
        shortcut_id,
        PANEL_SHORTCUT_ID | SCREENSHOT_SHORTCUT_ID | RECORD_SHORTCUT_ID
    )
}

/// Returns `true` when `shortcut_id` may enter key-release waiting even with no foreground
/// window (`GetForegroundWindow() == 0`, e.g. empty desktop or taskbar).
pub(crate) fn allows_empty_foreground(shortcut_id: &str) -> bool {
    !requires_target_authorization(shortcut_id)
}

/// Returns `true` when `shortcut_id` is authorized to dispatch. Every global shortcut still
/// requires an unlocked interactive `Default` input desktop; command shortcuts additionally
/// require a verified non-elevated, non-protected, non-password foreground target.
pub(crate) fn can_dispatch(
    shortcut_id: &str,
    desktop_authorized: bool,
    target_authorized: bool,
) -> bool {
    desktop_authorized && (!requires_target_authorization(shortcut_id) || target_authorized)
}

/// Decides whether an incoming `WM_HOTKEY` for a currently installed registration may proceed.
///
/// Normally a `WH_KEYBOARD_LL` observation (`hook_observed`) is required so synthetic `WM_HOTKEY`
/// messages cannot fire shortcuts. When an elevated/higher-IL window owns the foreground on the
/// interactive desktop (`uipi_suppressed && desktop_authorized`), Windows UIPI suppresses
/// `WH_KEYBOARD_LL` for Medium-IL processes while kernel `RegisterHotKey` still delivers
/// `WM_HOTKEY`; allow only non-selection global shortcuts through that fallback.
pub(crate) fn admit_wm_hotkey(
    shortcut_id: &str,
    hook_observed: bool,
    uipi_suppressed: bool,
    desktop_authorized: bool,
) -> HotKeyAdmission {
    if hook_observed {
        return HotKeyAdmission::AcceptHook;
    }
    if !requires_target_authorization(shortcut_id) && uipi_suppressed && desktop_authorized {
        HotKeyAdmission::AcceptUipiFallback
    } else {
        HotKeyAdmission::Reject
    }
}

/// Decides how `Hotkeys::fire` should handle a released global shortcut before dispatching.
pub(crate) fn plan_fire(shortcut_id: &str, context: LaunchContext) -> LaunchPlan {
    if !can_dispatch(
        shortcut_id,
        context.desktop_authorized,
        context.target_authorized,
    ) {
        return LaunchPlan::Block;
    }
    match shortcut_id {
        SCREENSHOT_SHORTCUT_ID | RECORD_SHORTCUT_ID => LaunchPlan::Dispatch,
        PANEL_SHORTCUT_ID => {
            if !context.panel_has_keyboard && context.selection_wanted && context.target_authorized
            {
                LaunchPlan::PrepareSelection
            } else {
                LaunchPlan::ClearSelectionAndDispatch
            }
        }
        _ => {
            if context.panel_has_keyboard {
                LaunchPlan::ClearSelectionAndDispatch
            } else {
                LaunchPlan::PrepareSelection
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn non_selection_global_shortcuts_allow_empty_and_unauthorized_foreground() {
        for id in [
            PANEL_SHORTCUT_ID,
            SCREENSHOT_SHORTCUT_ID,
            RECORD_SHORTCUT_ID,
        ] {
            assert!(!requires_target_authorization(id));
            assert!(allows_empty_foreground(id));
            assert!(can_dispatch(id, true, false));
            assert!(!can_dispatch(id, false, false));
            assert!(!can_dispatch(id, false, true));
        }

        assert_eq!(
            plan_fire(
                RECORD_SHORTCUT_ID,
                LaunchContext {
                    desktop_authorized: true,
                    target_authorized: false,
                    panel_has_keyboard: false,
                    selection_wanted: true,
                },
            ),
            LaunchPlan::Dispatch,
        );
        assert_eq!(
            plan_fire(
                SCREENSHOT_SHORTCUT_ID,
                LaunchContext {
                    desktop_authorized: true,
                    target_authorized: false,
                    panel_has_keyboard: false,
                    selection_wanted: true,
                },
            ),
            LaunchPlan::Dispatch,
        );
        // Summoning the panel over elevated/protected/password/empty focus still opens the panel
        // while clearing any prior summon and skipping foreign-window selection reads.
        assert_eq!(
            plan_fire(
                PANEL_SHORTCUT_ID,
                LaunchContext {
                    desktop_authorized: true,
                    target_authorized: false,
                    panel_has_keyboard: false,
                    selection_wanted: true,
                },
            ),
            LaunchPlan::ClearSelectionAndDispatch,
        );
        // Over an authorized window with selectionWanted, summoning the panel still prepares selection.
        assert_eq!(
            plan_fire(
                PANEL_SHORTCUT_ID,
                LaunchContext {
                    desktop_authorized: true,
                    target_authorized: true,
                    panel_has_keyboard: false,
                    selection_wanted: true,
                },
            ),
            LaunchPlan::PrepareSelection,
        );
        // Hiding a focused panel clears summon and dispatches without reading selection.
        assert_eq!(
            plan_fire(
                PANEL_SHORTCUT_ID,
                LaunchContext {
                    desktop_authorized: true,
                    target_authorized: false,
                    panel_has_keyboard: true,
                    selection_wanted: true,
                },
            ),
            LaunchPlan::ClearSelectionAndDispatch,
        );
    }

    #[test]
    fn command_shortcuts_require_authorized_foreground_target() {
        let command = "summarize-selection";
        assert!(requires_target_authorization(command));
        assert!(!allows_empty_foreground(command));
        assert!(!can_dispatch(command, true, false));
        assert!(!can_dispatch(command, false, true));
        assert!(can_dispatch(command, true, true));

        assert_eq!(
            plan_fire(
                command,
                LaunchContext {
                    desktop_authorized: true,
                    target_authorized: false,
                    panel_has_keyboard: false,
                    selection_wanted: false,
                },
            ),
            LaunchPlan::Block,
        );
        assert_eq!(
            plan_fire(
                command,
                LaunchContext {
                    desktop_authorized: true,
                    target_authorized: true,
                    panel_has_keyboard: false,
                    selection_wanted: false,
                },
            ),
            LaunchPlan::PrepareSelection,
        );
        assert_eq!(
            plan_fire(
                command,
                LaunchContext {
                    desktop_authorized: true,
                    target_authorized: true,
                    panel_has_keyboard: true,
                    selection_wanted: true,
                },
            ),
            LaunchPlan::ClearSelectionAndDispatch,
        );
    }

    #[test]
    fn locked_or_non_default_desktop_blocks_every_shortcut() {
        for id in [
            PANEL_SHORTCUT_ID,
            SCREENSHOT_SHORTCUT_ID,
            RECORD_SHORTCUT_ID,
            "summarize-selection",
        ] {
            assert_eq!(
                plan_fire(
                    id,
                    LaunchContext {
                        desktop_authorized: false,
                        target_authorized: true,
                        panel_has_keyboard: false,
                        selection_wanted: true,
                    },
                ),
                LaunchPlan::Block,
            );
        }
    }

    #[test]
    fn wm_hotkey_uipi_fallback_admits_only_non_selection_shortcuts_over_elevated_foreground() {
        for id in [
            PANEL_SHORTCUT_ID,
            SCREENSHOT_SHORTCUT_ID,
            RECORD_SHORTCUT_ID,
        ] {
            // Normal hardware hook observation always uses the hook path.
            assert_eq!(
                admit_wm_hotkey(id, true, false, true),
                HotKeyAdmission::AcceptHook
            );
            // Elevated foreground suppresses WH_KEYBOARD_LL under UIPI; allow non-selection
            // shortcuts only while on an unlocked interactive Default desktop.
            assert_eq!(
                admit_wm_hotkey(id, false, true, true),
                HotKeyAdmission::AcceptUipiFallback
            );
            // Locked or non-Default desktop still rejects unobserved WM_HOTKEY.
            assert_eq!(
                admit_wm_hotkey(id, false, true, false),
                HotKeyAdmission::Reject
            );
            // Same-IL or empty foreground (where WH_KEYBOARD_LL runs) rejects synthetic WM_HOTKEY.
            assert_eq!(
                admit_wm_hotkey(id, false, false, true),
                HotKeyAdmission::Reject
            );
        }

        // Command shortcuts never bypass WH_KEYBOARD_LL observation, even under UIPI.
        for command in ["testShortcut", "summarize-selection"] {
            assert_eq!(
                admit_wm_hotkey(command, true, false, true),
                HotKeyAdmission::AcceptHook
            );
            assert_eq!(
                admit_wm_hotkey(command, false, true, true),
                HotKeyAdmission::Reject
            );
            assert_eq!(
                admit_wm_hotkey(command, false, false, true),
                HotKeyAdmission::Reject
            );
        }
    }
}
