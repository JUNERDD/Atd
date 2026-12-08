use regex::Regex;
use serde_json::Value;
use std::sync::LazyLock;

const REDACTED: &str = "<redacted>";
static RULES: LazyLock<Vec<(Regex, &str)>> = LazyLock::new(|| {
    [
        (
            r#"(?i)\b[a-z][a-z0-9+.-]{1,15}://(?:[^\s"'\\<>]|<(?:data|product|local-app-data|temp|home|user|host)>)+"#,
            "<url>",
        ),
        (
            r#"(?i)(?:[a-z]:[\\/]+users[\\/]+|/(?:users|home)/)[^\\/\r\n"']+"#,
            "<home>",
        ),
        (r"(?i)\b(?:Bearer|Basic|Digest)\s+[^\s,]+", "<authorization>"),
        (
            r#"(?i)(?:\\*["'])?(?:[a-z0-9_.-]*(?:api[_-]?key|private[_-]?key|database[_-]?url|secret|token|password|passwd|cookie|credential|authorization|session[_-]?id)[a-z0-9_.-]*)\s*(?:\\*["'])?\s*[:=]\s*(?:\\\\\\"(?:[^"\\]|\\\\\\\\\\\\\\\\|\\\\\\\\\\\\\\"|\\\\\\\\[^"\\]|\\\\[^"\\]|\\[^"\\])*(?:\\\\\\")?|\\"(?:[^"\\]|\\\\\\\\|\\\\\\"|\\\\[^"\\]|\\[^"\\])*(?:\\")?|"(?:[^"\\]|\\.)*"?|\\'(?:[^'\\]|\\\\\\\\|\\\\\\'|\\\\[^'\\]|\\[^'\\])*(?:\\')?|'(?:[^'\\]|\\.)*'?|.*)"#,
            "<redacted-field>",
        ),
        (
            r"\b(?:eyJ[\w-]+\.[\w-]+\.[\w-]+|ai\.auth\.[\w-]+|(?:AKIA|ASIA)[0-9A-Z]{16}|(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|ntn_|hf_)[\w-]+)",
            "<credential>",
        ),
        (r"(?i)[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}", "<email>"),
        (r"[A-Za-z0-9_+/=-]{32,}", "<identifier>"),
    ]
    .into_iter()
    .map(|(p, s)| (Regex::new(p).expect("static redaction rule"), s))
    .collect()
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
        // Scrub known environment anchors and home paths before generic URLs so backslash
        // file:// paths cannot lose their drive prefix before path matching, while URL matching
        // absorbs any resulting <data>/<home>/<user>/<host> placeholders into <url>.
        for (pattern, replacement) in super::anchors::ANCHORS
            .iter()
            .chain(&RULES[1..2])
            .chain(&RULES[..1])
            .chain(&RULES[2..])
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

    #[test]
    fn scrubs_json_escaped_secrets_and_credentialed_dsns_in_jsonl_lines() {
        let detail = serde_json::json!({
            "api_key": "my-short-secret",
            "password": r#"P@ss"w0rd!2026\"#,
            "cookie": "sid=abc123; csrf=xyz",
            "database_url": "postgres://admin:p@ss!@db-internal:5432/prod",
            "status": 401,
        })
        .to_string();
        let dsns = serde_json::json!({
            "pg": "postgresql://svc:pgSecret9@10.0.0.12:5432/app?sslmode=require",
            "mysql": "mysql://root:mySql!99@db.corp:3306/main",
            "redis": "redis://:redisPass#1@cache.internal:6379/0",
            "mongo": "mongodb+srv://admin:m0ng0Pass@cluster0.example.net/prod",
            "amqp": "amqp://worker:mqPass!7@broker.internal:5672/vhost",
            "winFile": r"file://C:\Users\AliceWin\secret.txt",
        })
        .to_string();
        let line1 = serde_json::json!({
            "ts": "2026-12-08T00:00:00.000Z",
            "level": "error",
            "msg": "upstream request failed",
            "detail": detail,
            "endpoints": dsns,
        })
        .to_string();
        let truncated = r#"{"ts":"2026-12-08T00:00:01Z","level":"error","snippet":"{\"client_secret\":\"truncated-secret-tail"}"#;
        let double_escaped = serde_json::json!({
            "outer": serde_json::json!({ "payload": detail }).to_string(),
        })
        .to_string();

        let (clean, hits) = text(&format!("{line1}\n{truncated}\n{double_escaped}"));
        assert!(hits >= 11, "expected >= 11 redaction hits, got {hits}");
        for secret in [
            "my-short-secret",
            "P@ss",
            "w0rd!2026",
            "sid=abc123",
            "csrf=xyz",
            "db-internal",
            "p@ss!",
            "pgSecret9",
            "mySql!99",
            "redisPass#1",
            "m0ng0Pass",
            "mqPass!7",
            "AliceWin",
            "truncated-secret-tail",
        ] {
            assert!(!clean.contains(secret), "leaked {secret} in:\n{clean}");
        }
        for line in clean.lines() {
            serde_json::from_str::<Value>(line)
                .unwrap_or_else(|e| panic!("JSONL line corrupted ({e}): {line}"));
        }
        assert!(clean.contains(r#"\"status\":401"#));
    }
}
