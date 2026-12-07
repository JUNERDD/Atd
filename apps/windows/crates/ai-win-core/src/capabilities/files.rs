/// The filter is a semicolon-separated COMDLG_FILTERSPEC pattern, never a path.
pub fn filter(type_id: &str) -> Option<String> {
    let normalized = type_id.to_ascii_lowercase();
    let extensions = match normalized.as_str() {
        "public.image" => "*.png;*.jpg;*.jpeg;*.gif;*.bmp;*.tiff;*.webp;*.heic;*.avif",
        "public.plain-text" => "*.txt;*.md;*.log;*.csv",
        "public.text" => "*.txt;*.md;*.csv;*.html;*.xml;*.json",
        "com.adobe.pdf" => "*.pdf",
        "public.jpeg" => "*.jpg;*.jpeg",
        "public.png" => "*.png",
        "public.json" => "*.json",
        "public.comma-separated-values-text" => "*.csv",
        "public.movie" => "*.mp4;*.mov;*.avi;*.webm;*.mkv",
        "public.audio" => "*.mp3;*.wav;*.flac;*.m4a;*.ogg",
        ext if !ext.is_empty()
            && ext.len() <= 32
            && ext.bytes().all(|c| c.is_ascii_alphanumeric()) =>
        {
            return Some(format!("*.{ext}"));
        }
        _ => return None,
    };
    Some(extensions.into())
}

pub fn safe_name(name: &str) -> Option<&str> {
    if name.is_empty() || name.len()>255 || name.ends_with([' ','.'])
        || name.chars().any(|c| c.is_control() || matches!(c,'/'|'\\'|':'|'<'|'>'|'"'|'|'|'?'|'*'|'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')) {
        return None;
    }
    let stem = name.split('.').next()?.trim_end().to_ascii_uppercase();
    let reserved = matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$" | "CLOCK$"
    ) || ["COM", "LPT"].iter().any(|p| {
        stem.strip_prefix(p).is_some_and(|n| {
            matches!(
                n,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    });
    (!reserved).then_some(name)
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

#[cfg(test)]
mod tests {
    use super::*;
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
        assert_eq!(filter("com.adobe.pdf").as_deref(), Some("*.pdf"));
        assert!(filter("*.exe").is_none());
    }
}
