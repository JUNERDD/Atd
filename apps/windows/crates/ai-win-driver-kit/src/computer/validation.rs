//! Portable identifier, hash, UUID, error-envelope, and RFC-3339 deadline helpers for Computer Use.

use serde_json::{Value, json};
use std::time::Duration;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

pub type Reply = Result<Value, Value>;

pub fn error(code: &str, message: &str) -> Value {
    json!({"code": code, "message": message})
}

pub fn valid_id(value: &str) -> bool {
    (1..=128).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

pub fn valid_sha256_hex(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub fn valid_uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

pub fn now_rfc3339() -> String {
    OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .expect("UTC timestamp")
}

pub fn remaining_until(at: &str) -> Option<Duration> {
    let end = OffsetDateTime::parse(at, &Rfc3339).ok()?;
    Duration::try_from(end - OffsetDateTime::now_utc()).ok()
}
