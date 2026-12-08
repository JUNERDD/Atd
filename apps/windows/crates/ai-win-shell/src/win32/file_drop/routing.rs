pub(super) const MAX_OFFER_ATTACHABLE: u32 = 10;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum ClipboardOffer {
    Files,
    Png,
    Dib,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(super) struct AvailableFormats {
    pub files: bool,
    pub text: bool,
    pub png: bool,
    pub dib: bool,
}

/// Match macOS `PasteboardPaste.route`: `CF_HDROP` wins; an image (`PNG` or `CF_DIB`) is
/// intercepted only when no clipboard text (`CF_UNICODETEXT` / `CF_TEXT`) accompanies it, so
/// spreadsheet and rich-text copies still paste as text in WebView2.
pub(super) fn select_clipboard_offer(available: AvailableFormats) -> Option<ClipboardOffer> {
    if available.files {
        return Some(ClipboardOffer::Files);
    }
    if available.text {
        return None;
    }
    if available.png {
        Some(ClipboardOffer::Png)
    } else if available.dib {
        Some(ClipboardOffer::Dib)
    } else {
        None
    }
}

/// Normalize a drag offer's item count to satisfy the `files.drag` contract (`files >= 1` and
/// `1 <= attachable <= 10`, staying within the bridge's `0..=20` attachable schema limit).
pub(super) fn offer_counts(raw_count: u32) -> (u32, u32) {
    let files = raw_count.max(1);
    let attachable = files.min(MAX_OFFER_ATTACHABLE);
    (files, attachable)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn paste_routing_prefers_files_and_leaves_mixed_text_and_bitmap_to_webview() {
        // CF_HDROP always routes to file import, even when text/bitmap formats accompany it.
        assert_eq!(
            select_clipboard_offer(AvailableFormats {
                files: true,
                text: true,
                png: true,
                dib: true,
            }),
            Some(ClipboardOffer::Files),
        );
        assert_eq!(
            select_clipboard_offer(AvailableFormats {
                files: true,
                ..Default::default()
            }),
            Some(ClipboardOffer::Files),
        );

        // Spreadsheet / rich-text clipboards carry both text and bitmap previews; WebView2 must paste text.
        for (png, dib) in [(true, true), (true, false), (false, true), (false, false)] {
            assert_eq!(
                select_clipboard_offer(AvailableFormats {
                    files: false,
                    text: true,
                    png,
                    dib,
                }),
                None,
            );
        }

        // Image-only clipboards prefer PNG over CF_DIB, and accept CF_DIB alone (PrintScreen).
        assert_eq!(
            select_clipboard_offer(AvailableFormats {
                files: false,
                text: false,
                png: true,
                dib: true,
            }),
            Some(ClipboardOffer::Png),
        );
        assert_eq!(
            select_clipboard_offer(AvailableFormats {
                files: false,
                text: false,
                png: false,
                dib: true,
            }),
            Some(ClipboardOffer::Dib),
        );
        assert_eq!(select_clipboard_offer(AvailableFormats::default()), None);
    }

    #[test]
    fn drag_offer_counts_report_at_least_one_and_validate_against_files_drag_schema() {
        assert_eq!(offer_counts(0), (1, 1));
        assert_eq!(offer_counts(1), (1, 1));
        assert_eq!(offer_counts(4), (4, 4));
        assert_eq!(offer_counts(10), (10, 10));
        assert_eq!(offer_counts(25), (25, 10));

        for raw in [0, 1, 5, 10, 25] {
            let (files, attachable) = offer_counts(raw);
            assert!(files >= 1);
            assert!((1..=20).contains(&attachable));
            let payload = json!({ "phase": "over", "files": files, "attachable": attachable });
            assert!(
                ai_win_core::bridge::coding::event("files.drag", payload).is_ok(),
                "files.drag payload must satisfy bridge schema for raw={raw}"
            );
        }
    }
}
