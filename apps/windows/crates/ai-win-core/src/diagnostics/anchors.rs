use regex::{Regex, RegexBuilder};
use std::sync::LazyLock;

const ENV_ANCHORS: [(&str, &str, bool); 9] = [
    ("AI_AGENT_DATA_DIR", "<data>", false),
    ("ATD_HOME", "<product>", false),
    ("AI_ATD_HOME", "<product>", false),
    ("LOCALAPPDATA", "<local-app-data>", false),
    ("TEMP", "<temp>", false),
    ("TMP", "<temp>", false),
    ("USERPROFILE", "<home>", false),
    ("USERNAME", "<user>", true),
    ("COMPUTERNAME", "<host>", true),
];

// Compile literal values as case-insensitive anchors once. Never put their original values in
// log records or errors. A custom data directory can sit outside a normal user profile.
pub(super) static ANCHORS: LazyLock<Vec<(Regex, &'static str)>> =
    LazyLock::new(|| compile_anchors(|name| std::env::var(name).ok()));

fn strip_extended_prefix(raw: &str) -> (&str, bool) {
    let bytes = raw.as_bytes();
    let is_sep = |b: u8| b == b'/' || b == b'\\';
    if bytes.len() >= 4
        && is_sep(bytes[0])
        && is_sep(bytes[1])
        && bytes[2] == b'?'
        && is_sep(bytes[3])
    {
        if bytes.len() >= 8 && bytes[4..7].eq_ignore_ascii_case(b"UNC") && is_sep(bytes[7]) {
            return (&raw[8..], true);
        }
        return (&raw[4..], false);
    }
    (raw, false)
}

pub(super) fn anchor_pattern(value: &str, word: bool) -> Option<(usize, String)> {
    if !(3..=2048).contains(&value.len()) {
        return None;
    }
    if word {
        let trimmed = value.trim_end_matches(['/', '\\']);
        if trimmed.len() < 3 {
            return None;
        }
        return Some((trimmed.len(), format!(r"\b{}\b", regex::escape(trimmed))));
    }
    let (rest, force_unc) = strip_extended_prefix(value);
    let trimmed = rest.trim_end_matches(['/', '\\']);
    if trimmed.len() < 3 {
        return None;
    }
    let leading_sep = force_unc || trimmed.starts_with(['/', '\\']);
    let segments: Vec<&str> = trimmed
        .split(['/', '\\'])
        .filter(|segment| !segment.is_empty())
        .collect();
    if segments.is_empty()
        || (!leading_sep
            && segments.len() == 1
            && segments[0].len() == 2
            && segments[0].as_bytes()[1] == b':')
    {
        return None;
    }
    let specificity = segments.iter().map(|s| s.len()).sum::<usize>() + segments.len();
    let joined = segments
        .into_iter()
        .map(regex::escape)
        .collect::<Vec<_>>()
        .join(r"[\\/]+");
    let pattern = if leading_sep {
        format!(r"[\\/]+{joined}")
    } else {
        joined
    };
    Some((specificity, pattern))
}

pub(super) fn compile_anchors(
    lookup: impl Fn(&str) -> Option<String>,
) -> Vec<(Regex, &'static str)> {
    let mut paths = Vec::new();
    let mut words = Vec::new();
    for (name, replacement, word) in ENV_ANCHORS {
        let Some(value) = lookup(name) else {
            continue;
        };
        let Some((specificity, pattern)) = anchor_pattern(&value, word) else {
            continue;
        };
        if word {
            words.push((pattern, replacement));
        } else {
            paths.push((specificity, pattern, replacement));
        }
    }
    // Match deeper subdirectories (such as ATD_HOME inside AI_AGENT_DATA_DIR or TEMP inside
    // LOCALAPPDATA) before shorter parent anchors.
    paths.sort_by_key(|a| std::cmp::Reverse(a.0));
    let mut rules = Vec::with_capacity(paths.len() + words.len());
    let mut seen = Vec::new();
    for (_, pattern, replacement) in paths
        .into_iter()
        .chain(words.into_iter().map(|(p, r)| (0, p, r)))
    {
        if seen.contains(&pattern) {
            continue;
        }
        if let Ok(regex) = RegexBuilder::new(&pattern).case_insensitive(true).build() {
            seen.push(pattern);
            rules.push((regex, replacement));
        }
    }
    rules
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_raw_json_escaped_and_forward_slash_windows_anchors() {
        let rules = compile_anchors(|name| match name {
            "AI_AGENT_DATA_DIR" => Some(r"D:\ClientSecret\AtdData\".into()),
            "ATD_HOME" => Some(r"D:\ClientSecret\AtdData\atd".into()),
            "LOCALAPPDATA" => Some(r"\\?\F:\Profiles\Alice (Corp)\AppData\Local".into()),
            "TEMP" => Some(r"E:\PrivateTmp\Alice+Bob".into()),
            "TMP" => Some(r"E:\PrivateTmp\Alice+Bob\".into()),
            "USERPROFILE" => Some(r"\\corp-fs\profiles\Alice.Corp".into()),
            _ => None,
        });
        assert_eq!(rules.len(), 5);
        let mut line = r#"{"atd":"D:\\ClientSecret\\AtdData\\atd\\skills","data":"D:\\ClientSecret\\AtdData\\logs\\service.log","nested":"D:\\\\ClientSecret\\\\AtdData\\\\db","fwd":"D:/ClientSecret/AtdData/cfg.json","local":"F:\\Profiles\\Alice (Corp)\\AppData\\Local\\Atd","tmp":"E:/PrivateTmp/Alice+Bob/run.tmp","unc":"\\\\corp-fs\\profiles\\Alice.Corp\\docs"}"#.to_owned();
        for (regex, replacement) in &rules {
            line = regex.replace_all(&line, *replacement).into_owned();
        }
        for secret in ["ClientSecret", "AtdData", "Alice", "PrivateTmp", "corp-fs"] {
            assert!(!line.contains(secret), "leaked {secret} in {line}");
        }
        assert!(line.contains(r#""atd":"<product>\\skills""#));
        assert!(line.contains(r#""data":"<data>\\logs\\service.log""#));
        assert!(line.contains(r#""fwd":"<data>/cfg.json""#));
        assert!(line.contains(r#""local":"<local-app-data>\\Atd""#));
        assert!(line.contains(r#""tmp":"<temp>/run.tmp""#));
        assert!(line.contains(r#""unc":"<home>\\docs""#));
    }

    #[test]
    fn rejects_bare_drive_roots_and_handles_multibyte_utf8_extended_paths() {
        assert!(anchor_pattern(r"C:\", false).is_none());
        assert!(anchor_pattern(r"\\?\D:\", false).is_none());
        assert!(anchor_pattern("///", false).is_none());
        let (_, pat) = anchor_pattern(r"\\?\éü\用户目录", false).expect("multibyte extended path");
        let re = RegexBuilder::new(&pat)
            .case_insensitive(true)
            .build()
            .unwrap();
        assert!(re.is_match(r"éü\\用户目录\\config.json"));
    }
}
