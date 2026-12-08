//! Canonical Windows DOS reserved device-name, filename-segment, bidi/control, and display-path
//! validators shared across `file-index` and the Windows host crates.

/// Returns `true` for Unicode bidirectional formatting and isolate control characters.
pub const fn is_bidi_control(ch: char) -> bool {
    matches!(
        ch,
        '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'
    )
}

/// Returns `true` when `text` contains any control (`0x00..=0x1F`, `\x7F`, C1) or bidi character.
pub fn has_unsafe_display_chars(text: &str) -> bool {
    text.chars()
        .any(|ch| ch.is_control() || is_bidi_control(ch))
}

/// Strips control and bidi formatting characters and truncates to `max_chars` scalar values.
pub fn sanitize_display_text(text: &str, max_chars: usize) -> String {
    text.chars()
        .filter(|ch| !ch.is_control() && !is_bidi_control(*ch))
        .take(max_chars)
        .collect()
}

/// Returns `true` for characters forbidden inside a single Windows filename or path segment,
/// including C0/DEL/C1 control characters, path separators, wildcards, and ADS `:`.
pub const fn is_forbidden_windows_char(ch: char) -> bool {
    ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
}

/// Returns `true` when `name` (with or without extensions, trailing dots/spaces, or pre-dot
/// spaces) resolves to a reserved Windows DOS device name (`CON`, `PRN`, `AUX`, `NUL`,
/// `CONIN$`, `CONOUT$`, `CLOCK$`, `COM0..9`, `LPT0..9`, or ISO-8859-1 superscripts `¹²³`).
pub fn is_dos_device_name(name: &str) -> bool {
    let stem = name
        .trim_end_matches([' ', '.'])
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end_matches(' ');
    ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$", "CLOCK$"]
        .iter()
        .any(|device| stem.eq_ignore_ascii_case(device))
        || (stem.get(..3).is_some_and(|prefix| {
            prefix.eq_ignore_ascii_case("COM") || prefix.eq_ignore_ascii_case("LPT")
        }) && matches!(
            stem.get(3..),
            Some(
                "0" | "1"
                    | "2"
                    | "3"
                    | "4"
                    | "5"
                    | "6"
                    | "7"
                    | "8"
                    | "9"
                    | "\u{00B9}"
                    | "\u{00B2}"
                    | "\u{00B3}"
            )
        ))
}

/// Alias for [`is_dos_device_name`] retained for Explorer protocol callers.
pub fn is_reserved_dos_device_name(name: &str) -> bool {
    is_dos_device_name(name)
}

/// Validates a non-empty Windows path component against trailing spaces/dots, forbidden
/// characters (controls, separators, wildcards, ADS `:`), and reserved DOS device names.
pub fn is_valid_windows_path_component(name: &str) -> bool {
    !name.is_empty()
        && !name.ends_with([' ', '.'])
        && !name.chars().any(is_forbidden_windows_char)
        && !is_dos_device_name(name)
}

/// Validates a single user-facing or asset Windows filename segment (`1..=255` UTF-8 bytes,
/// no bidi/control/forbidden characters, no trailing space or dot, and not a DOS device name).
pub fn is_valid_windows_filename_segment(name: &str) -> bool {
    name.len() <= 255 && !name.chars().any(is_bidi_control) && is_valid_windows_path_component(name)
}

/// Returns `Some(name)` when `name` is a valid single Windows filename segment.
pub fn safe_name(name: &str) -> Option<&str> {
    is_valid_windows_filename_segment(name).then_some(name)
}

#[cfg(any(windows, test))]
fn display_normal_component(name: &std::ffi::OsStr) -> Option<&str> {
    name.to_str()
        .filter(|part| is_valid_windows_path_component(part))
}

#[cfg(windows)]
fn is_ordinary_unc_endpoint(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with(' ')
        && !name.ends_with([' ', '.'])
        && !name.chars().any(is_forbidden_windows_char)
}

/// Converts a resolved Windows file path to ordinary drive or UNC spelling, including long
/// paths. A name that ordinary Win32 path parsing could reinterpret has no safe display path.
#[cfg(windows)]
pub fn windows_display_path(path: &std::path::Path) -> Option<std::path::PathBuf> {
    use std::path::{Component, PathBuf, Prefix};

    let mut components = path.components();
    let Component::Prefix(prefix) = components.next()? else {
        return None;
    };
    let mut display = match prefix.kind() {
        Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => {
            if components.next()? != Component::RootDir {
                return None;
            }
            PathBuf::from(format!("{}:\\", char::from(letter)))
        }
        Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => {
            let (server, share) = (server.to_str()?, share.to_str()?);
            if !is_ordinary_unc_endpoint(server) || !is_ordinary_unc_endpoint(share) {
                return None;
            }
            PathBuf::from(format!(r"\\{server}\{share}"))
        }
        _ => return None,
    };
    for component in components {
        match component {
            Component::RootDir => {}
            Component::Normal(name) => {
                display.push(display_normal_component(name)?);
            }
            _ => return None,
        }
    }
    Some(display)
}

#[cfg(test)]
mod tests {
    use std::ffi::OsStr;

    use super::*;

    #[test]
    fn recognizes_all_reserved_dos_devices_and_superscripts() {
        for reserved in [
            "CON",
            "con.txt",
            "CON .txt",
            "CON.",
            "PRN",
            "AUX",
            "NUL.log",
            "CONIN$",
            "CONOUT$",
            "CLOCK$",
            "clock$.md",
            "COM0",
            "COM0.txt",
            "COM9.bin",
            "LPT0",
            "LPT1",
            "COM\u{00B9}.txt",
            "lPt\u{00B9}.md",
            "LPT\u{00B2}",
            "LPT\u{00B3}.doc",
        ] {
            assert!(is_dos_device_name(reserved), "{reserved}");
            assert!(!is_valid_windows_path_component(reserved), "{reserved}");
            assert!(!is_valid_windows_filename_segment(reserved), "{reserved}");
        }
        for ordinary in [
            "CONSOLE",
            "COM10",
            "COM10.md",
            "LPT10",
            "clock",
            "com.zen.png",
        ] {
            assert!(!is_dos_device_name(ordinary), "{ordinary}");
            assert!(is_valid_windows_filename_segment(ordinary), "{ordinary}");
            assert_eq!(safe_name(ordinary), Some(ordinary));
        }
    }

    #[test]
    fn rejects_forbidden_chars_ads_trailing_dots_spaces_and_bidi_controls() {
        for invalid in [
            "",
            "logo.",
            "file ",
            "C:",
            "target.md:ads",
            "notes/other.md",
            r"notes\other.md",
            "wild*.txt",
            "ask?.txt",
            "quote\".txt",
            "pipe|.txt",
            "lt<.txt",
            "gt>.txt",
            "nul\0.txt",
            "ctrl\x1f.txt",
            "del\x7f.txt",
            "bidi\u{200e}.txt",
            "bidi\u{061c}.txt",
            "bidi\u{202e}.txt",
            "bidi\u{2067}.txt",
        ] {
            assert!(!is_valid_windows_filename_segment(invalid), "{invalid:?}");
            assert!(safe_name(invalid).is_none(), "{invalid:?}");
        }
        let oversized = "a".repeat(256);
        assert!(!is_valid_windows_filename_segment(&oversized));
        assert!(is_valid_windows_filename_segment(&"a".repeat(255)));
        assert!(has_unsafe_display_chars("bad\u{202e}name"));
        assert_eq!(sanitize_display_text("safe\u{200f}\ntext", 64), "safetext");
    }

    #[test]
    fn allows_leading_ascii_spaces_while_rejecting_trailing_spaces_dots_and_controls() {
        for valid in [
            " file.md",
            "  leading folder",
            " .env",
            " CON",
            " report 1.txt",
        ] {
            assert!(is_valid_windows_path_component(valid), "{valid:?}");
            assert!(is_valid_windows_filename_segment(valid), "{valid:?}");
            assert_eq!(display_normal_component(OsStr::new(valid)), Some(valid));
        }
        for invalid in [" ", "   ", " file.md ", " file.", "\tfile.md", " \nfile.md"] {
            assert!(!is_valid_windows_path_component(invalid), "{invalid:?}");
            assert_eq!(display_normal_component(OsStr::new(invalid)), None);
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_display_path_preserves_leading_space_components() {
        use std::path::{Path, PathBuf};

        for (input, expected) in [
            (r"\\?\C:\dir\ file.md", r"C:\dir\ file.md"),
            (r"C:\ leading\  nested\ .env", r"C:\ leading\  nested\ .env"),
            (
                r"\\?\UNC\Server\Share\ folder\ note.txt",
                r"\\Server\Share\ folder\ note.txt",
            ),
        ] {
            assert_eq!(
                windows_display_path(Path::new(input)),
                Some(PathBuf::from(expected)),
                "{input}"
            );
        }
        for rejected in [
            r"\\?\C:\dir\ ",
            r"\\?\C:\dir\ file.md ",
            r"\\?\C:\dir\ file.",
            r"\\?\UNC\ Server\Share\file.md",
            r"\\?\UNC\Server\ Share\file.md",
        ] {
            assert_eq!(
                windows_display_path(Path::new(rejected)),
                None,
                "{rejected}"
            );
        }
    }
}
