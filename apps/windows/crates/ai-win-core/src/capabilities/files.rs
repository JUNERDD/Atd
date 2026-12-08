use std::path::PathBuf;
pub use win_path::{is_valid_windows_filename_segment, safe_name};

/// The filter is a semicolon-separated COMDLG_FILTERSPEC pattern, never a path.
pub fn filter(type_id: &str) -> Option<String> {
    let normalized = type_id.to_ascii_lowercase();
    if let Some(extensions) = super::uti::extensions(&normalized) {
        return Some(extensions.into());
    }
    if !normalized.contains('.')
        && (1..=32).contains(&normalized.len())
        && normalized.as_bytes()[0].is_ascii_alphanumeric()
        && normalized
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'+' | b'-'))
    {
        return Some(format!("*.{normalized}"));
    }
    None
}

pub fn open_without_confirmation(name: &str) -> bool {
    safe_name(name).is_some()
        && name.rsplit_once('.').is_some_and(|(_, ext)| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "txt"
                    | "md"
                    | "csv"
                    | "pdf"
                    | "png"
                    | "jpg"
                    | "jpeg"
                    | "gif"
                    | "bmp"
                    | "webp"
                    | "wav"
                    | "mp3"
                    | "mp4"
            )
        })
}

/// A modal picker may complete after the service revoked its call or disconnected.
/// Consult the same invocation after the picker returns and before using any selected paths.
pub fn use_selection<T>(
    paths: &[PathBuf],
    active: impl Fn() -> bool,
    consume: impl FnOnce(&[PathBuf]) -> Result<T, String>,
) -> Result<T, String> {
    if !active() {
        return Err("The file request was cancelled.".into());
    }
    consume(paths)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_revocation_during_selection_blocks_the_read_or_import() {
        use std::cell::Cell;

        let live = Cell::new(true);
        let connected = Cell::new(true);
        let active = || live.get() && connected.get();
        let paths = vec![PathBuf::from("selected.txt")];
        for revoked in [true, false] {
            live.set(!revoked);
            connected.set(revoked);
            let result: Result<(), String> = use_selection(&paths, active, |_| {
                panic!("A withdrawn selection must never reach the consumer")
            });
            assert!(result.is_err());
        }
        live.set(true);
        connected.set(true);
        assert_eq!(
            use_selection(&paths, active, |items| Ok(items.to_vec())),
            Ok(paths.clone())
        );
        assert!(use_selection(&[], active, |items| Ok(items.is_empty())).unwrap());
    }

    #[test]
    fn validates_names_before_file_dialog_or_open() {
        assert!(open_without_confirmation("notes.pdf"));
        for n in [
            "notes.pdf.exe",
            "command.PS1",
            "job.cmd",
            "setup.msi",
            "helper.vbs",
            "data.bat",
            "NUL.txt",
            "archive:part.txt",
            "launch.exe.",
        ] {
            assert!(!open_without_confirmation(n));
        }
        for invalid in [
            "COM0.txt",
            "LPT0.png",
            "CLOCK$.txt",
            "CON .txt",
            "COM\u{00B9}.txt",
            "name\u{200e}.txt",
            "name\u{061c}.txt",
            "name\x7f.txt",
        ] {
            assert!(!is_valid_windows_filename_segment(invalid), "{invalid}");
        }
        assert!(is_valid_windows_filename_segment("com.zen.png"));
        assert_eq!(filter("com.adobe.pdf").as_deref(), Some("*.pdf"));
        assert!(filter("*.exe").is_none());
    }

    #[test]
    fn resolves_all_canonical_atd_utis_wildcards_and_extensions() {
        // Every UTI in apps/agent-service/src/plugins/triggers/file-types.ts (40 entries).
        const CANONICAL_UTIS: [&str; 40] = [
            "public.image",
            "public.audio",
            "public.audiovisual-content",
            "public.movie",
            "public.video",
            "public.text",
            "public.plain-text",
            "public.utf8-plain-text",
            "public.utf16-plain-text",
            "public.html",
            "public.xml",
            "public.json",
            "public.yaml",
            "public.comma-separated-values-text",
            "public.tab-separated-values-text",
            "net.daringfireball.markdown",
            "public.rtf",
            "com.adobe.pdf",
            "com.microsoft.word.doc",
            "org.openxmlformats.wordprocessingml.document",
            "com.microsoft.excel.xls",
            "org.openxmlformats.spreadsheetml.sheet",
            "com.microsoft.powerpoint.ppt",
            "org.openxmlformats.presentationml.presentation",
            "public.zip-archive",
            "public.png",
            "public.jpeg",
            "com.compuserve.gif",
            "public.heic",
            "public.heif",
            "public.tiff",
            "org.webmproject.webp",
            "public.svg-image",
            "com.microsoft.bmp",
            "public.mp3",
            "public.mpeg-4-audio",
            "com.microsoft.waveform-audio",
            "public.aiff-audio",
            "public.mpeg-4",
            "com.apple.quicktime-movie",
        ];
        for uti in CANONICAL_UTIS {
            let spec =
                filter(uti).unwrap_or_else(|| panic!("missing filter for canonical UTI {uti}"));
            assert!(
                spec.split(';')
                    .all(|part| part.starts_with("*.") && part.len() >= 3),
                "invalid COMDLG_FILTERSPEC pattern for {uti}: {spec}"
            );
            assert_eq!(
                filter(&uti.to_ascii_uppercase()).as_deref(),
                Some(spec.as_str())
            );
        }

        for wildcard in ["public.data", "public.item", "public.content"] {
            assert_eq!(filter(wildcard).as_deref(), Some("*.*"), "{wildcard}");
        }
        for extra in [
            ("org.oasis-open.opendocument.text", "*.odt"),
            ("org.oasis-open.opendocument.spreadsheet", "*.ods"),
            ("org.oasis-open.opendocument.presentation", "*.odp"),
            ("com.microsoft.ico", "*.ico"),
            ("org.7-zip.7-zip-archive", "*.7z"),
            (
                "public.source-code",
                "*.rs;*.ts;*.tsx;*.js;*.jsx;*.mjs;*.cjs;*.py;*.go;*.java;*.kt;*.swift;*.c;*.h;*.cpp;*.hpp;*.cs;*.rb;*.php;*.lua;*.dart;*.zig;*.sql;*.sh;*.ps1;*.html;*.css",
            ),
            ("docx", "*.docx"),
            ("c++", "*.c++"),
        ] {
            assert_eq!(filter(extra.0).as_deref(), Some(extra.1), "{}", extra.0);
        }
        for rejected in [
            "",
            "*.exe",
            "../pdf",
            "com.example.unknown-uti",
            "-bad",
            "a\\b",
        ] {
            assert!(filter(rejected).is_none(), "expected None for {rejected}");
        }
    }
}
