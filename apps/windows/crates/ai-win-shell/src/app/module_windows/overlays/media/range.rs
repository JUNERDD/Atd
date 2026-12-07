#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Range {
    pub start: u64,
    pub end: u64,
}

impl Range {
    pub(super) fn len(self) -> u64 {
        self.end - self.start
    }
}

pub(super) fn select(length: u64, header: Option<&str>) -> Option<Range> {
    if length == 0 {
        return None;
    }
    let Some(header) = header else {
        return Some(Range {
            start: 0,
            end: length,
        });
    };
    if header.len() > 128 {
        return None;
    }
    let (start, end) = header.strip_prefix("bytes=")?.split_once('-')?;
    if start.is_empty() {
        let count = number(end)?;
        return (count > 0).then_some(Range {
            start: length.saturating_sub(count),
            end: length,
        });
    }
    let start = number(start)?;
    if start >= length {
        return None;
    }
    let end = if end.is_empty() {
        length
    } else {
        number(end)?.saturating_add(1).min(length)
    };
    (start < end).then_some(Range { start, end })
}

fn number(value: &str) -> Option<u64> {
    if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    value.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supports_valid_media_seek_ranges_and_rejects_other_requests() {
        for (header, expected) in [
            (None, Some(Range { start: 0, end: 100 })),
            (Some("bytes=25-31"), Some(Range { start: 25, end: 32 })),
            (
                Some("bytes=50-"),
                Some(Range {
                    start: 50,
                    end: 100,
                }),
            ),
            (Some("bytes=0-999"), Some(Range { start: 0, end: 100 })),
            (
                Some("bytes=-10"),
                Some(Range {
                    start: 90,
                    end: 100,
                }),
            ),
            (Some("bytes=-999"), Some(Range { start: 0, end: 100 })),
            (Some("bytes=-0"), None),
            (Some("bytes=100-"), None),
            (Some("bytes=73-8"), None),
            (Some("bytes=1-5,7-9"), None),
            (Some("bytes=+1-"), None),
            (Some("bytes=0-18446744073709551616"), None),
        ] {
            assert_eq!(select(100, header), expected);
        }
        assert!(select(0, None).is_none());
    }
}
