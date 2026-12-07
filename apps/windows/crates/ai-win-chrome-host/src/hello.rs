use serde::{Deserialize, Serialize};

pub const EXE: &str = "atd-chrome-host.exe";
pub const SHELL_EXE: &str = "Atd.exe";
pub const FLAVOR: &str = if cfg!(debug_assertions) {
    "dev"
} else {
    "release"
};
pub const APP_ID: &str = if cfg!(debug_assertions) {
    "com.junerdd.ai.dev"
} else {
    "com.junerdd.ai"
};
pub const HOST_NAME: &str = if cfg!(debug_assertions) {
    "com.junerdd.atd.chrome.dev"
} else {
    "com.junerdd.atd.chrome"
};
pub const EXTENSION_ID: &str = if cfg!(debug_assertions) {
    "eolengaocpdgjapbjdfpfcokjpgjaedi"
} else {
    "lcjihbdaipfphmofnhlocknjpnocbjbf"
};

pub fn origin() -> String {
    format!("chrome-extension://{EXTENSION_ID}/")
}

pub fn valid_origin(value: &str) -> bool {
    value
        .strip_prefix("chrome-extension://")
        .and_then(|s| s.strip_suffix('/'))
        .is_some_and(|id| id.len() == 32 && id.bytes().all(|byte| (b'a'..=b'p').contains(&byte)))
}

pub fn valid_parent_time(parent: u64, child: u64) -> bool {
    parent != 0 && parent <= child
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HostHello {
    pub v: u8,
    pub t: String,
    pub origin: String,
    pub pid: u32,
    pub ppid: u32,
    pub browser_path: String,
}

impl HostHello {
    pub fn matches(&self, pid: u32, ppid: u32) -> bool {
        self.v == 1
            && self.t == "host.hello"
            && valid_origin(&self.origin)
            && self.origin == origin()
            && self.pid == pid
            && self.ppid == ppid
            && (1..=4096).contains(&self.browser_path.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origin_is_exact_and_parent_cannot_be_newer() {
        assert!(valid_origin(&origin()));
        assert!(!valid_origin(&(origin() + "page.html")));
        assert!(!valid_origin("https://example.com"));
        assert!(valid_parent_time(100, 100));
        assert!(!valid_parent_time(101, 100));
        assert!(!valid_parent_time(0, 100));
    }
}
