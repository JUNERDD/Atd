use super::targets::error;
use serde_json::Value;
use std::time::{Duration, Instant};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

// Wall time crosses K2. Cap it by both the server's deadline and the remaining monotonic grant.
pub(super) fn for_selection(envelope: &Value, until: Instant) -> Result<i64, Value> {
    let expired = || error("timeout", "The selected Chrome request expired.");
    let now = OffsetDateTime::now_utc();
    let remaining = until.saturating_duration_since(Instant::now());
    let service = envelope["deadlineAt"]
        .as_str()
        .and_then(|value| OffsetDateTime::parse(value, &Rfc3339).ok())
        .ok_or_else(expired)?;
    let deadline = service.min(now + remaining.min(Duration::from_millis(2500)));
    if deadline <= now {
        return Err(expired());
    }
    i64::try_from(deadline.unix_timestamp_nanos() / 1_000_000).map_err(|_| expired())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn limits_selected_actions_by_service_and_run_deadlines() {
        let service = OffsetDateTime::now_utc() + Duration::from_secs(10);
        let env = json!({"deadlineAt":service.format(&Rfc3339).unwrap()});
        assert!(for_selection(&env, Instant::now()).is_err());
        assert!(for_selection(&json!({"deadlineAt":"invalid"}), Instant::now()).is_err());
        let beyond = Instant::now() + Duration::from_secs(30);
        let maximum = OffsetDateTime::now_utc() + Duration::from_millis(2600);
        let limited = i128::from(for_selection(&env, beyond).unwrap()) * 1_000_000;
        assert!(limited <= maximum.unix_timestamp_nanos());
        let sooner = OffsetDateTime::now_utc() + Duration::from_millis(500);
        let env = json!({"deadlineAt":sooner.format(&Rfc3339).unwrap()});
        assert_eq!(
            i128::from(for_selection(&env, beyond).unwrap()),
            sooner.unix_timestamp_nanos() / 1_000_000
        );
    }
}
