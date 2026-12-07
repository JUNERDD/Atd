use std::collections::HashSet;

use super::path::NormalizedPath;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoopbackOrigin(String);

impl LoopbackOrigin {
    pub fn parse(origin: &str) -> Option<Self> {
        let base = origin.strip_suffix('/').unwrap_or(origin);
        let (host, port) = base.strip_prefix("http://")?.rsplit_once(':')?;
        if !matches!(host, "127.0.0.1" | "[::1]" | "localhost")
            || port.is_empty()
            || !port.bytes().all(|byte| byte.is_ascii_digit())
            || port.parse::<u16>().ok()? == 0
        {
            return None;
        }
        Some(Self(base.to_owned()))
    }

    pub fn http(&self) -> &str {
        &self.0
    }

    pub fn websocket(&self) -> String {
        format!("ws://{}", &self.0["http://".len()..])
    }
}

pub fn allows(path: &NormalizedPath, query: Option<&str>) -> bool {
    let parts = path.segments();
    if parts == ["__open_in_editor"] {
        return query.is_some_and(editor_query);
    }

    if let Some(prefix) = parts.first().filter(|part| part.starts_with('@')) {
        let allowed = match prefix.as_str() {
            "@vite" | "@id" => true,
            "@fs" => parts.len() > 1,
            "@react-refresh" => parts.len() == 1,
            _ => false,
        };
        if !allowed {
            return false;
        }
    }

    let mut import = false;
    let mut url = false;
    let mut worker = Vec::with_capacity(2);
    if let Some(query) = query.filter(|query| !query.is_empty()) {
        for item in query.split('&') {
            match item.split_once('=') {
                None if item == "import" => import = true,
                None if item == "url" => url = true,
                None if item == "no-inline" => {}
                None if item == "worker_file" => worker.push("worker_file"),
                Some(("type", "module")) => worker.push("type"),
                Some(("t", value)) if (1..=20).contains(&value.len()) && decimal(value) => {}
                Some(("v", value))
                    if (1..=64).contains(&value.len())
                        && value.bytes().all(|byte| byte.is_ascii_alphanumeric()) => {}
                _ => return false,
            }
        }
    }
    (!url || import) && (worker.is_empty() || worker == ["worker_file", "type"])
}

fn editor_query(query: &str) -> bool {
    let mut seen = HashSet::new();
    query.split('&').all(|item| {
        let Some((key, value)) = item.split_once('=') else {
            return false;
        };
        !value.is_empty()
            && seen.insert(key)
            && match key {
                "file" | "editor" => true,
                "line" | "col" => value.len() <= 10 && decimal(value),
                _ => false,
            }
    })
}

fn decimal(value: &str) -> bool {
    value.bytes().all(|byte| byte.is_ascii_digit())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn confines_dev_proxy_to_loopback_vite_origin() {
        let origin = LoopbackOrigin::parse("http://[::1]:5181/").unwrap();
        assert_eq!(origin.websocket(), "ws://[::1]:5181");
        for invalid in [
            "http://127.0.0.1:5181/path",
            "http://127.0.0.1:5181?query=1",
            "http://127.0.0.1:0",
            "http://localhost:5181#x",
            "https://localhost:5181",
            "http://localhost@host:5181",
        ] {
            assert!(LoopbackOrigin::parse(invalid).is_none(), "{invalid}");
        }
    }

    #[test]
    fn preserves_vite_modules_and_variants() {
        let path = NormalizedPath::parse("/@fs/C:/repo/lib.js").unwrap();
        for query in [
            "t=123&v=ab12",
            "import&url&no-inline",
            "worker_file&type=module",
        ] {
            assert!(allows(&path, Some(query)), "{query}");
        }
        for query in [
            "raw",
            "inline",
            "url",
            "worker_file",
            "type=module&worker_file",
            "t=-1",
        ] {
            assert!(!allows(&path, Some(query)), "{query}");
        }
        let editor = NormalizedPath::parse("/__open_in_editor").unwrap();
        assert!(allows(&editor, Some("file=C%3A%2Ffile.ts&line=11&col=2")));
        assert!(!allows(&editor, Some("file=one&file=two")));
    }
}
