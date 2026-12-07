use regex::Regex;
use serde_json::Value;
use std::sync::LazyLock;

const REDACTED: &str = "<redacted>";
static RULES: LazyLock<Vec<(Regex, &str)>> = LazyLock::new(|| {
    [
    (r#"(?i)\b(?:https?|wss?|file|ai-app|ai-view|ai-userapp)://[^\s"'<>]+"#,"<url>"),
    (r#"(?i)(?:[a-z]:[\\/]+users[\\/]+|/(?:users|home)/)[^\\/\r\n"']+"#,"<home>"),
    (r"(?i)\b(?:Bearer|Basic|Digest)\s+[^\s,]+","<authorization>"),
    (r#"(?i)(?:[a-z0-9_.-]*(?:api[_-]?key|private[_-]?key|database[_-]?url|secret|token|password|passwd|cookie|credential|authorization|session[_-]?id)[a-z0-9_.-]*)\s*["']?\s*[:=]\s*.*"#,"<redacted-field>"),
    (r"\b(?:eyJ[\w-]+\.[\w-]+\.[\w-]+|ai\.auth\.[\w-]+|(?:AKIA|ASIA)[0-9A-Z]{16}|(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|ntn_|hf_)[\w-]+)","<credential>"),
    (r"(?i)[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}","<email>"),
    (r"[A-Za-z0-9_+/=-]{32,}","<identifier>"),
].into_iter().map(|(p,s)|(Regex::new(p).expect("static redaction rule"),s)).collect()
});

pub fn prefix(input: &str, bytes: usize) -> &str {
    let mut i = input.len().min(bytes);
    while !input.is_char_boundary(i) {
        i -= 1;
    }
    &input[..i]
}

pub fn text(input: &str) -> (String, usize) {
    // Process each whole line before truncating; redacting a prefix could expose the beginning
    // of a credential split by the display budget.
    let mut result = String::new();
    let mut hits = 0;
    let mut pem = false;
    for line in input.lines() {
        if line.contains("-----BEGIN ") {
            pem = !line.contains("-----END ");
            if !result.is_empty() {
                result.push('\n');
            }
            result.push_str("<redacted-pem>");
            hits += 1;
            continue;
        }
        if pem {
            if line.contains("-----END ") {
                pem = false;
            }
            continue;
        }
        let mut clean = line.to_owned();
        // Scrub URLs, known environment anchors, home paths, and credential patterns before
        // applying the UTF-8 display limit. This also removes a secret straddling the cutoff.
        for (pattern, replacement) in RULES[..1]
            .iter()
            .chain(super::anchors::ANCHORS.iter())
            .chain(&RULES[1..])
        {
            hits += pattern.find_iter(&clean).count();
            clean = pattern.replace_all(&clean, *replacement).into_owned();
        }
        if !result.is_empty() {
            result.push('\n');
        }
        if clean.len() > 4096 {
            const SUFFIX: &str = "…[truncated:4KiB]";
            result.push_str(prefix(&clean, 4096 - SUFFIX.len()));
            result.push_str(SUFFIX);
        } else {
            result.push_str(&clean);
        }
    }
    (result, hits)
}

fn sensitive(key: &str) -> bool {
    let key = key.to_ascii_lowercase().replace(['_', '-'], "");
    [
        "secret",
        "token",
        "cookie",
        "credential",
        "authorization",
        "password",
        "passwd",
        "privatekey",
        "apikey",
        "sessionid",
        "databaseurl",
    ]
    .iter()
    .any(|s| key.contains(s))
}

pub fn json(node: &mut Value) -> usize {
    match node {
        Value::Object(obj) => {
            let mut hits = 0;
            for (k, mut v) in std::mem::take(obj) {
                let (key, n) = text(&k);
                hits += n;
                if sensitive(&k) {
                    v = Value::String(REDACTED.into());
                    hits += 1;
                } else {
                    hits += json(&mut v);
                }
                obj.insert(key, v);
            }
            hits
        }
        Value::Array(a) => a.iter_mut().map(json).sum(),
        Value::String(s) => {
            let (clean, hits) = text(s);
            *s = clean;
            hits
        }
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn redacts_pem_blocks_and_truncates_unicode_only_after_cleaning() {
        let source = format!(
            "-----BEGIN TEST BLOCK-----\nprivate fixture\n-----END TEST BLOCK-----\n{}",
            "工".repeat(2000)
        );
        let (clean, hits) = text(&source);
        assert_eq!(hits, 1);
        assert!(!clean.contains("private fixture"));
        assert!(clean.ends_with("…[truncated:4KiB]"));
        assert!(clean.lines().all(|v| v.len() <= 4096));
    }
    #[test]
    fn strips_structured_and_free_text_identifiers_before_excerpting() {
        let mut input = serde_json::json!({"nested":[{"Api_Key":"sensitive example"}],
            "summary":"C:\\Users\\Example\\code https://example.test/private?q=example Bearer test-message"});
        assert!(json(&mut input) >= 4);
        let clean = input.to_string();
        for removed in ["sensitive example", "Example", "?q=", "test-message"] {
            assert!(!clean.contains(removed));
        }
    }
}
