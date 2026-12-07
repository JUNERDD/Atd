pub const ACTION: &str = "https://atd-widget.invalid/open";

pub fn route(value: &str) -> bool {
    value.starts_with('/')
        && !value.starts_with("//")
        && value.len() <= 512
        && !value
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace() || ch == '\\')
}

pub(super) fn link(value: &str) -> String {
    let mut url = url::Url::parse(ACTION).expect("The widget action origin is static.");
    url.query_pairs_mut()
        .append_pair("route", if route(value) { value } else { "/" });
    escape(url.as_str())
}

pub(super) fn escape(value: &str) -> String {
    let mut result = String::with_capacity(value.len());
    for character in value.chars() {
        match character {
            '&' => result.push_str("&amp;"),
            '<' => result.push_str("&lt;"),
            '>' => result.push_str("&gt;"),
            '"' => result.push_str("&quot;"),
            '\'' => result.push_str("&#39;"),
            _ => result.push(character),
        }
    }
    result
}
