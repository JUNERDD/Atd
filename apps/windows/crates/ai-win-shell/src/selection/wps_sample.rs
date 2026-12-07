use serde_json::Value;

pub(super) const RECENT_MS: u64 = 2_000;

#[derive(Clone, Debug)]
pub(super) struct Sample {
    request_id: String,
    event: (String, u64, u64, bool),
}

impl Sample {
    pub(super) fn remaining_ms(&self, now: u64) -> u64 {
        RECENT_MS.saturating_sub(now.saturating_sub(self.event.2))
    }

    pub(super) fn has_content(&self) -> bool {
        self.event.3
    }

    pub(super) fn unchanged(&self, next: &Self) -> bool {
        self.event == next.event && self.request_id != next.request_id
    }
}

pub(super) fn parse_sample(value: &Value, window: u32, since: u64, now: u64) -> Option<Sample> {
    if !["installed", "connected", "sampled"]
        .into_iter()
        .all(|key| value[key].as_bool() == Some(true))
    {
        return None;
    }
    let request_id = value["requestId"].as_str().filter(|id| {
        id.len() == 24
            && id
                .bytes()
                .all(|unit| unit.is_ascii_digit() || (b'a'..=b'f').contains(&unit))
    })?;
    let event = &value["event"];
    let when = event["occurredAt"].as_u64()?;
    if when < since
        || when > now
        || now.saturating_sub(when) > RECENT_MS
        || event["kind"] != "cells"
        || event["windowHandle"].as_u64() != Some(u64::from(window))
    {
        return None;
    }
    let instance = event["instance"].as_str().filter(|value| {
        (1..=80).contains(&value.len())
            && value
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    })?;
    let sequence = event["sequence"].as_u64().filter(|value| *value != 0)?;
    let content = event["hasContent"].as_bool()?;
    Some(Sample {
        request_id: request_id.to_owned(),
        event: (instance.to_owned(), sequence, when, content),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample() -> Value {
        json!({
            "installed":true,"connected":true,"sampled":true,"requestId":"0123456789abcdef01234567",
            "event":{"windowHandle":47,"kind":"cells","instance":"instance","sequence":4,
                     "occurredAt":102,"hasContent":true},
        })
    }

    #[test]
    fn only_fresh_matched_windows_are_admitted() {
        let mut data = sample();
        assert!(parse_sample(&data, 47, 100, 110).unwrap().has_content());
        assert!(parse_sample(&data, 48, 100, 110).is_none());
        assert!(parse_sample(&data, 47, 103, 110).is_none());
        assert!(parse_sample(&data, 47, 100, 101).is_none());
        assert!(parse_sample(&data, 47, 100, 2103).is_none());
        let fresh = parse_sample(&data, 47, 100, 2100).unwrap();
        assert_eq!(fresh.remaining_ms(2100), 2);
        assert_eq!(fresh.remaining_ms(2102), 0);
        data["event"]
            .as_object_mut()
            .unwrap()
            .remove("windowHandle");
        assert!(parse_sample(&data, 47, 100, 110).is_none());
        data = sample();
        data["sampled"] = false.into();
        assert!(parse_sample(&data, 47, 100, 110).is_none());
    }

    #[test]
    fn click_requires_new_request_and_same_occurrence() {
        let mut data = sample();
        let before = parse_sample(&data, 47, 100, 110).unwrap();
        assert!(!before.unchanged(&before));
        data["requestId"] = "fedcba9876543210fedcba98".into();
        assert!(before.unchanged(&parse_sample(&data, 47, 100, 110).unwrap()));
        data["event"]["hasContent"] = false.into();
        let after = parse_sample(&data, 47, 100, 110).unwrap();
        assert!(!after.has_content());
        assert!(!before.unchanged(&after));
    }
}
