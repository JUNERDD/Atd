use regex::Regex;
use std::sync::LazyLock;

// Compile literal values as case-insensitive anchors once. Never put their original values in
// log records or errors. A custom data directory can sit outside a normal user profile.
pub(super) static ANCHORS: LazyLock<Vec<(Regex, &'static str)>> = LazyLock::new(|| {
    let mut rules = Vec::new();
    for (name, replacement, word) in [
        ("AI_AGENT_DATA_DIR", "<data>", false),
        ("ATD_HOME", "<product>", false),
        ("AI_ATD_HOME", "<product>", false),
        ("LOCALAPPDATA", "<local-app-data>", false),
        ("TEMP", "<temp>", false),
        ("TMP", "<temp>", false),
        ("USERPROFILE", "<home>", false),
        ("USERNAME", "<user>", true),
        ("COMPUTERNAME", "<host>", true),
    ] {
        let Ok(value) = std::env::var(name) else {
            continue;
        };
        if !(3..=2048).contains(&value.len()) {
            continue;
        }
        let mut pattern = regex::escape(value.trim_end_matches(['/', '\\']));
        if word {
            pattern = format!(r"\b{pattern}\b");
        }
        if !pattern.is_empty()
            && let Ok(regex) = regex::RegexBuilder::new(&pattern)
                .case_insensitive(true)
                .build()
        {
            rules.push((regex, replacement));
        }
    }
    rules
});
