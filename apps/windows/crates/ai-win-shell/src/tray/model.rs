#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Status {
    Unavailable,
    Attention,
    Running,
    Idle,
}

pub(super) fn status(available: bool, running: u64, attention: u64) -> Status {
    if !available {
        Status::Unavailable
    } else if attention > 0 {
        Status::Attention
    } else if running > 0 {
        Status::Running
    } else {
        Status::Idle
    }
}

pub(super) fn tooltip(text: &str) -> [u16; 128] {
    let mut buffer = [0; 128];
    let mut offset = 0;
    for ch in text.chars().filter(|ch| !ch.is_control()) {
        let end = offset + ch.len_utf16();
        if end >= buffer.len() {
            break;
        }
        ch.encode_utf16(&mut buffer[offset..end]);
        offset = end;
    }
    buffer
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub(super) enum Symbol {
    Plugin,
    Bolt,
    Clock,
    Gear,
    Bell,
    Message,
    Check,
    Warning,
}

pub(super) fn symbol(name: Option<&str>) -> Symbol {
    match name {
        Some("bolt" | "bolt.fill" | "bolt.circle" | "bolt.circle.fill") => Symbol::Bolt,
        Some("clock" | "clock.fill" | "timer" | "hourglass") => Symbol::Clock,
        Some("gear" | "gearshape" | "gearshape.fill") => Symbol::Gear,
        Some("bell" | "bell.fill" | "bell.badge") => Symbol::Bell,
        Some("message" | "message.fill" | "bubble.left" | "bubble.left.fill") => Symbol::Message,
        Some("checkmark" | "checkmark.circle" | "checkmark.circle.fill") => Symbol::Check,
        Some("exclamationmark.triangle" | "exclamationmark.triangle.fill") => Symbol::Warning,
        _ => Symbol::Plugin,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attention_takes_precedence_and_disconnect_invalidates_counts() {
        assert_eq!(status(false, 7, 9), Status::Unavailable);
        assert_eq!(status(true, 7, 9), Status::Attention);
        assert_eq!(status(true, 7, 0), Status::Running);
        assert_eq!(status(true, 0, 0), Status::Idle);
    }

    #[test]
    fn caps_tooltip_without_splitting_surrogates_or_inserting_nulls() {
        let nearly_full = "a".repeat(126);
        assert_eq!(tooltip(&format!("{nearly_full}🪟"))[126..], [0, 0]);
        let result = tooltip(&format!("{}🪟a", "a".repeat(125)));
        assert_eq!(
            String::from_utf16(&result[..127]).unwrap().chars().last(),
            Some('🪟')
        );
        assert_eq!(result[127], 0);
        assert_eq!(tooltip("A\0\nB")[..3], [65, 66, 0]);
    }

    #[test]
    fn maps_aliases_and_falls_back_for_symbols_windows_cannot_display() {
        assert_eq!(symbol(Some("bolt.fill")), Symbol::Bolt);
        assert_eq!(symbol(Some("gearshape.fill")), Symbol::Gear);
        assert_eq!(symbol(Some("message.fill")), Symbol::Message);
        assert_eq!(symbol(Some("unknown.not.a.symbol")), Symbol::Plugin);
        assert_eq!(symbol(None), Symbol::Plugin);
    }

    #[test]
    fn tray_dialogs_share_arbiter_with_screen_capture_and_release_after_prompt() {
        use ai_win_core::capabilities::arbiter::{DeviceArbiter, DeviceResource};

        let arbiter = DeviceArbiter::default();
        let run_dialog = |present: fn() -> bool| -> Result<bool, String> {
            let _dialog = arbiter
                .claim(&[DeviceResource::Dialog])
                .map_err(str::to_owned)?;
            assert!(arbiter.claim(&[DeviceResource::ScreenCapture]).is_err());
            assert!(arbiter.claim(&[DeviceResource::Dialog]).is_err());
            Ok(present())
        };

        for blocker in [DeviceResource::ScreenCapture, DeviceResource::Dialog] {
            let held = arbiter.claim(&[blocker]).unwrap();
            assert_eq!(run_dialog(|| true), Err("Device is busy".into()));
            drop(held);
        }

        assert_eq!(run_dialog(|| false), Ok(false));
        assert_eq!(run_dialog(|| true), Ok(true));
        assert!(arbiter.claim(&[DeviceResource::ScreenCapture]).is_ok());
    }
}
