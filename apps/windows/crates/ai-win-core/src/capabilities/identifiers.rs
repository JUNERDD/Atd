//! Canonical identifier and display-text validators shared across `ai-win-core`,
//! `ai-win-relay`, and `ai-win-shell`.

pub use win_path::{has_unsafe_display_chars, is_bidi_control, sanitize_display_text};

pub fn valid_runtime_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id.as_bytes().first().is_some_and(ascii_lower_or_digit)
        && id.as_bytes().last().is_some_and(ascii_lower_or_digit)
        && !id.contains("--")
        && !id.contains("..")
        && id
            .as_bytes()
            .iter()
            .all(|byte| ascii_lower_or_digit(byte) || b"-.".contains(byte))
}

fn ascii_lower_or_digit(byte: &u8) -> bool {
    byte.is_ascii_lowercase() || byte.is_ascii_digit()
}

pub fn valid_surface(name: &str) -> bool {
    (1..=128).contains(&name.len())
        && name.as_bytes()[0].is_ascii_alphanumeric()
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte))
}

pub fn valid_view_call_id(id: &str) -> bool {
    !id.is_empty()
        && id.chars().count() <= 256
        && !id.bytes().any(|b| matches!(b, b'/' | b'\\' | b'%'))
        && !id.chars().any(char::is_control)
        && id != "."
        && id != ".."
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_runtime_surface_and_view_call_identifiers() {
        assert!(valid_runtime_id("a.plugin-1"));
        for bad in ["", ".foo", "foo-", "a..b", "a--b", "Upper", "a_b"] {
            assert!(!valid_runtime_id(bad), "{bad}");
        }

        assert!(valid_surface("main_surface-1"));
        for bad in ["", "-main", "_main", "a.b", "a/b"] {
            assert!(!valid_surface(bad), "{bad}");
        }

        assert!(valid_view_call_id("call:1"));
        assert!(valid_view_call_id("toolu_01ABC"));
        for bad in ["", ".", "..", "a/b", "a\\b", "a%20b", "call\n1"] {
            assert!(!valid_view_call_id(bad), "{bad}");
        }
    }

    #[test]
    fn sanitizes_full_bidi_and_control_character_set() {
        for ch in ['\u{061c}', '\u{200e}', '\u{200f}', '\u{202e}', '\u{2067}'] {
            let input = format!("safe{ch}text");
            assert!(has_unsafe_display_chars(&input));
            assert_eq!(sanitize_display_text(&input, 64), "safetext");
        }
        assert!(!has_unsafe_display_chars("Atd — Window 1"));
        assert_eq!(sanitize_display_text("abcdef", 3), "abc");
    }
}
