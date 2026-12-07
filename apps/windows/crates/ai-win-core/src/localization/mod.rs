//! Native text shares the macOS String Catalog and the renderer's en/zh-CN preference.

mod generated;

#[derive(Clone, Copy)]
enum Message {
    Text(&'static str),
    Plural {
        one: &'static str,
        other: &'static str,
    },
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub enum Locale {
    #[default]
    English,
    SimplifiedChinese,
}

impl Locale {
    pub fn from_renderer_language(language: &str) -> Option<Self> {
        match language {
            "en" => Some(Self::English),
            "zh-CN" => Some(Self::SimplifiedChinese),
            _ => None,
        }
    }

    pub fn renderer_language(self) -> &'static str {
        match self {
            Self::English => "en",
            Self::SimplifiedChinese => "zh-CN",
        }
    }

    /// Pass the list in Windows' GetUserPreferredUILanguages preference order.
    pub fn from_preferred_languages<'a>(languages: impl IntoIterator<Item = &'a str>) -> Self {
        languages
            .into_iter()
            .find_map(|tag| {
                let tag = tag.to_ascii_lowercase();
                let mut parts = tag.split('-');
                match parts.next() {
                    Some("en") => Some(Self::English),
                    Some("zh") if !matches!(parts.next(), Some("hant" | "hk" | "mo" | "tw")) => {
                        Some(Self::SimplifiedChinese)
                    }
                    _ => None,
                }
            })
            .unwrap_or_default()
    }

    pub fn text(self, key: &str) -> Option<&'static str> {
        match self.message(key)? {
            Message::Text(value) => Some(value),
            Message::Plural { .. } => None,
        }
    }

    pub fn plural(self, key: &str, count: u64) -> Option<String> {
        let Message::Plural { one, other } = self.message(key)? else {
            return None;
        };
        let form = if count == 1 { one } else { other };
        Some(form.replace("%arg", &count.to_string()))
    }

    fn message(self, key: &str) -> Option<Message> {
        let chunks = match self {
            Self::English => generated::strings_en::CHUNKS,
            Self::SimplifiedChinese => generated::strings_zh_hans::CHUNKS,
        };
        let index = chunks.partition_point(|chunk| chunk.last().is_some_and(|entry| entry.0 < key));
        let chunk = chunks.get(index)?;
        let index = chunk.binary_search_by_key(&key, |(name, _)| *name).ok()?;
        Some(chunk[index].1)
    }

    pub fn catalog_entry_count(self) -> usize {
        match self {
            Self::English => generated::strings_en::COUNT,
            Self::SimplifiedChinese => generated::strings_zh_hans::COUNT,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_both_catalogs_and_the_renderer_language_mapping() {
        assert_eq!(
            Locale::English.catalog_entry_count(),
            Locale::SimplifiedChinese.catalog_entry_count()
        );
        for locale in [Locale::English, Locale::SimplifiedChinese] {
            assert!(locale.catalog_entry_count() >= 978);
            assert_eq!(
                Locale::from_renderer_language(locale.renderer_language()),
                Some(locale)
            );
        }
        assert_eq!(
            Locale::English.text("windows.miniPanel.move"),
            Some("Move mini panel")
        );
        assert_eq!(
            Locale::SimplifiedChinese.text("windows.miniPanel.move"),
            Some("拖动迷你面板")
        );
        assert_eq!(
            Locale::from_preferred_languages(["fr-FR", "zh-Hans", "en-US"]),
            Locale::SimplifiedChinese
        );
        assert_eq!(
            Locale::from_preferred_languages(["zh-TW", "en-US"]),
            Locale::English
        );
        assert_eq!(
            Locale::from_preferred_languages(["zh-Hans-HK", "en-US"]),
            Locale::SimplifiedChinese
        );
        assert_eq!(
            Locale::from_preferred_languages(["fr-FR", "ja-JP"]),
            Locale::English
        );
        assert_eq!(Locale::English.text("missing-key"), None);
    }

    #[test]
    fn expands_string_catalog_plurals_and_preserves_surrounding_text() {
        assert_eq!(
            Locale::English
                .plural("capture.commands.copiedLines", 1)
                .as_deref(),
            Some("Copied 1 line of text")
        );
        assert_eq!(
            Locale::English
                .plural("capture.commands.copiedLines", 4)
                .as_deref(),
            Some("Copied 4 lines of text")
        );
        assert_eq!(
            Locale::SimplifiedChinese
                .plural("capture.commands.copiedLines", 1)
                .as_deref(),
            Some("已复制 1 行文字")
        );
        assert!(
            Locale::English
                .plural("commandReview.placeholder.staged", 3)
                .unwrap()
                .ends_with(" — press ↩ to run, or add a note")
        );
    }
}
