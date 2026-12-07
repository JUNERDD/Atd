pub(super) fn allow_affinity(affinity: Option<u32>, none: u32) -> bool {
    affinity == Some(none)
}

pub(super) fn may_render(armed_target: bool, current: bool, opener: Option<bool>) -> bool {
    armed_target && current && opener == Some(true)
}

pub(super) fn can_copy(history: Option<bool>, roaming: Option<bool>) -> bool {
    history == Some(false) && roaming == Some(false)
}

/// Clipboard ownership can change even when the documented sequence counter wraps. Check the
/// observed generation and the native owner under the same open clipboard lock.
pub fn may_restore(expected: u32, current: u32, owned: bool) -> bool {
    expected != 0 && owned && current == expected
}

#[cfg(test)]
mod tests {
    use super::{allow_affinity, can_copy, may_render, may_restore};

    #[test]
    fn display_protection_requires_an_explicit_none_result() {
        assert!(allow_affinity(Some(0), 0));
        for affinity in [None, Some(1), Some(17), Some(255)] {
            assert!(!allow_affinity(affinity, 0));
        }
    }

    #[test]
    fn delayed_render_requires_the_open_clipboard_to_belong_to_the_active_target() {
        assert!(may_render(true, true, Some(true)));
        assert!(!may_render(true, true, None));
        assert!(!may_render(true, true, Some(false)));
        assert!(!may_render(false, true, Some(true)));
        assert!(!may_render(true, false, Some(true)));
    }

    #[test]
    fn copy_only_admits_two_explicitly_disabled_privacy_settings() {
        for history in [None, Some(false), Some(true)] {
            for roaming in [None, Some(false), Some(true)] {
                assert_eq!(
                    can_copy(history, roaming),
                    (history, roaming) == (Some(false), Some(false))
                );
            }
        }
    }

    #[test]
    fn restoration_is_scoped_to_the_owned_generation() {
        assert!(may_restore(48, 48, true));
        assert!(!may_restore(48, 49, true));
        assert!(!may_restore(48, 48, false));
        assert!(!may_restore(0, 0, true));
    }
}
