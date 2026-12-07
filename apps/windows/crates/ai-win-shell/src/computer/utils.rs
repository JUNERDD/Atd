use serde_json::{Value, json};
use std::time::{Duration, SystemTime};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

pub(super) type Reply = Result<Value, Value>;

pub(super) fn error(code: &str, message: &str) -> Value {
    json!({"code":code,"message":message})
}

pub(super) fn now() -> String {
    OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .expect("UTC timestamp")
}

pub(super) fn id() -> String {
    // SAFETY: CoCreateGuid needs no apartment or pointers.
    let value = unsafe { windows::Win32::System::Com::CoCreateGuid() }
        .expect("the system GUID generator is available");
    format!("{value:?}").to_ascii_lowercase()
}

// The service serializes deadlineAt using Date.toISOString(), always with UTC milliseconds.
pub(super) fn remaining(at: &str) -> Option<Duration> {
    let ascii = at.as_bytes();
    if ascii.len() != 24
        || !at.is_ascii()
        || &at[4..5] != "-"
        || &at[7..8] != "-"
        || &at[10..11] != "T"
        || &at[13..14] != ":"
        || &at[16..17] != ":"
        || &at[19..20] != "."
        || &at[23..] != "Z"
    {
        return None;
    }
    let date = time::Date::from_calendar_date(
        at[..4].parse().ok()?,
        at[5..7].parse::<u8>().ok()?.try_into().ok()?,
        at[8..10].parse().ok()?,
    )
    .ok()?;
    let end = SystemTime::from(
        date.with_hms_milli(
            at[11..13].parse().ok()?,
            at[14..16].parse().ok()?,
            at[17..19].parse().ok()?,
            at[20..23].parse().ok()?,
        )
        .ok()?
        .assume_utc(),
    );
    end.duration_since(SystemTime::now()).ok()
}
