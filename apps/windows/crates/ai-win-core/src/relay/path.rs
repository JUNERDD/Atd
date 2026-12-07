use std::fmt::Write;

pub const MAX_PATH_BYTES: usize = 4096;
pub const RENDERER_ORIGIN: &str = "ai-app://renderer";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PathError {
    Origin,
    Absolute,
    Length,
    EmptySegment,
    DotSegment,
    Character,
    Escape,
    Utf8,
    Query,
}

/// Parses raw custom-scheme URLs without resolving dot segments or normalizing the authority.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RawUrl<'a> {
    pub origin: &'a str,
    pub path: &'a str,
    pub query: Option<&'a str>,
}

impl<'a> RawUrl<'a> {
    pub fn parse(raw: &'a str, origin: &'a str) -> Result<Self, PathError> {
        let suffix = raw.strip_prefix(origin).ok_or(PathError::Origin)?;
        if !suffix.is_empty() && !suffix.starts_with(['/', '?', '#']) {
            return Err(PathError::Origin);
        }
        let (suffix, _) = suffix.split_once('#').unwrap_or((suffix, ""));
        let (path, query) = match suffix.split_once('?') {
            Some((path, query)) => (path, Some(query)),
            None => (suffix, None),
        };
        if query.is_some_and(|query| !valid_query(query)) {
            return Err(PathError::Query);
        }
        Ok(Self {
            origin,
            path: if path.is_empty() { "/" } else { path },
            query,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NormalizedPath(Vec<String>);

impl NormalizedPath {
    pub fn parse(raw: &str) -> Result<Self, PathError> {
        if raw.len() > MAX_PATH_BYTES {
            return Err(PathError::Length);
        }
        let relative = raw.strip_prefix('/').ok_or(PathError::Absolute)?;
        if relative.is_empty() {
            return Ok(Self(Vec::new()));
        }
        relative
            .split('/')
            .map(decode_segment)
            .collect::<Result<_, _>>()
            .map(Self)
    }

    pub fn segments(&self) -> &[String] {
        &self.0
    }

    pub fn is_api(&self) -> bool {
        self.0.first().is_some_and(|part| part == "v1")
    }

    pub fn encoded(&self) -> String {
        let mut encoded = String::new();
        for segment in &self.0 {
            encoded.push('/');
            encoded.push_str(&encode_segment(segment));
        }
        if encoded.is_empty() {
            encoded.push('/');
        }
        encoded
    }
}

pub fn encode_segment(segment: &str) -> String {
    let mut encoded = String::with_capacity(segment.len());
    for byte in segment.bytes() {
        if unreserved(byte) {
            encoded.push(char::from(byte));
        } else {
            let _ = write!(encoded, "%{byte:02X}");
        }
    }
    encoded
}

fn decode_segment(raw: &str) -> Result<String, PathError> {
    if raw.is_empty() {
        return Err(PathError::EmptySegment);
    }

    let mut decoded = Vec::with_capacity(raw.len());
    let mut bytes = raw.bytes();
    while let Some(byte) = bytes.next() {
        if byte == b'%' {
            let value = read_escape(&mut bytes).ok_or(PathError::Escape)?;
            if matches!(value, b'/' | b'\\' | b'%' | 0..=31 | 127) {
                return Err(PathError::Escape);
            }
            decoded.push(value);
        } else if path_char(byte) {
            decoded.push(byte);
        } else {
            return Err(PathError::Character);
        }
    }

    let segment = String::from_utf8(decoded).map_err(|_| PathError::Utf8)?;
    if matches!(segment.as_str(), "." | "..") {
        return Err(PathError::DotSegment);
    }
    Ok(segment)
}

fn valid_query(query: &str) -> bool {
    let mut bytes = query.bytes();
    while let Some(byte) = bytes.next() {
        if byte == b'%' {
            if read_escape(&mut bytes).is_none() {
                return false;
            }
        } else if !path_char(byte) && !matches!(byte, b'/' | b'?') {
            return false;
        }
    }
    true
}

fn read_escape(bytes: &mut std::str::Bytes<'_>) -> Option<u8> {
    let high = char::from(bytes.next()?).to_digit(16)?;
    let low = char::from(bytes.next()?).to_digit(16)?;
    Some((high as u8) * 16 + low as u8)
}

fn unreserved(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || b"-._~".contains(&byte)
}

fn path_char(byte: u8) -> bool {
    unreserved(byte) || b"!$&'()*+,;=:@".contains(&byte)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_once_and_canonicalizes() {
        let path = NormalizedPath::parse("/v1/%63af%C3%A9/one+two").unwrap();
        assert_eq!(path.segments(), ["v1", "café", "one+two"]);
        assert_eq!(path.encoded(), "/v1/caf%C3%A9/one%2Btwo");
        assert!(path.is_api());
        assert_eq!(NormalizedPath::parse("/").unwrap().encoded(), "/");
    }

    #[test]
    fn rejects_ambiguous_or_invalid_segments() {
        for path in [
            "v1", "//v1", "/v1/", "/.", "/..", "/.%2e", "/a/%2f", "/a/%5c", "/%25", "/%1f", "/%7F",
            "/%FF", "/%z1", "/%", "/café", "/a\\b",
        ] {
            assert!(NormalizedPath::parse(path).is_err(), "{path}");
        }
        assert!(NormalizedPath::parse(&format!("/{}", "a".repeat(MAX_PATH_BYTES))).is_err());
    }

    #[test]
    fn requires_exact_authority_and_rfc3986_query() {
        for url in [
            "ai-app://renderer.example/",
            "ai-app://renderer:12/",
            "ai-app://renderer@elsewhere/",
            "ai-app://renderer/?q=%",
            "ai-app://renderer/?q=a b",
        ] {
            assert!(RawUrl::parse(url, RENDERER_ORIGIN).is_err(), "{url}");
        }
        let url = RawUrl::parse("ai-app://renderer/?a=%20/?x#settings", RENDERER_ORIGIN).unwrap();
        assert_eq!(url.query, Some("a=%20/?x"));
    }
}
