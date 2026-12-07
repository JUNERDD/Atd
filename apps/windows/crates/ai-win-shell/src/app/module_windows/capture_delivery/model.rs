use serde_json::Value;
use std::time::Instant;

pub(super) const ATTACHMENT_LIMIT: u64 = 64 * 1024 * 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Issue {
    TooLarge,
    Import,
    Copy,
    Preview,
    Save(super::file::Failure, bool),
    Cancelled(bool),
    Saving,
}

pub(super) fn attachable(size: Option<u64>) -> Result<(), Issue> {
    match size {
        Some(n) if n > ATTACHMENT_LIMIT => Err(Issue::TooLarge),
        Some(n) if n > 0 => Ok(()),
        _ => Err(Issue::Import),
    }
}

pub(super) fn submit(size: Option<u64>, enqueue: impl FnOnce() -> bool) -> Result<(), Issue> {
    attachable(size)?;
    if enqueue() {
        Ok(())
    } else {
        Err(Issue::Import)
    }
}

pub(super) fn imported(value: &Value) -> Result<Value, Issue> {
    let resources = value["resources"].as_array().ok_or(Issue::Import)?;
    let [file] = resources.as_slice() else {
        return Err(
            if resources.is_empty() && value["failures"][0]["reason"] == "tooLarge" {
                Issue::TooLarge
            } else {
                Issue::Import
            },
        );
    };
    if file["id"].as_str().is_none_or(str::is_empty) {
        return Err(Issue::Import);
    }
    Ok(file.clone())
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Action {
    Cancel,
    Discard,
    Save,
    Retry,
}

impl Issue {
    pub(super) fn can_retry(self) -> bool {
        matches!(
            self,
            Self::Preview | Self::Import | Self::Save(_, true) | Self::Cancelled(true)
        )
    }
}

impl Action {
    pub(super) fn for_issue(issue: Issue) -> &'static [Self] {
        match issue {
            Issue::Saving => &[Action::Cancel],
            issue if issue.can_retry() => &[Action::Discard, Action::Save, Action::Retry],
            _ => &[Action::Discard, Action::Save],
        }
    }
}

#[derive(Debug, Eq, PartialEq)]
pub(super) enum Paint {
    Waiting,
    Ready,
    Fallback,
}

impl Paint {
    pub(super) fn state(
        available: bool,
        ready: bool,
        seen_ready: bool,
        deadline: Instant,
        now: Instant,
    ) -> Self {
        if !available || (!seen_ready && now >= deadline) {
            Self::Fallback
        } else if ready {
            Self::Ready
        } else {
            Self::Waiting
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::time::Duration;

    #[test]
    fn exact_attachment_limit_is_inclusive() {
        assert_eq!(attachable(Some(ATTACHMENT_LIMIT)), Ok(()));
        assert_eq!(attachable(Some(ATTACHMENT_LIMIT + 1)), Err(Issue::TooLarge));
        assert_eq!(attachable(Some(0)), Err(Issue::Import));
        assert_eq!(attachable(None), Err(Issue::Import));
    }

    #[test]
    fn only_one_successful_resource_is_delivered_and_non_capacity_failures_offer_retry() {
        let storage = json!({"resources":[],"failures":[{"reason":"unreadable"}]});
        let capacity = json!({"resources":[],"failures":[{"reason":"tooLarge"}]});
        let success = json!({"resources":[{"id":"confirmation-fixture"}],"failures":[]});
        let malformed = json!({"resources":[{"id":"first"},{"id":"second"}],"failures":[]});
        assert_eq!(imported(&storage), Err(Issue::Import));
        assert!(Action::for_issue(Issue::Import).contains(&Action::Retry));
        assert!(Action::for_issue(Issue::Preview).contains(&Action::Retry));
        assert_eq!(imported(&capacity), Err(Issue::TooLarge));
        assert!(!Action::for_issue(Issue::TooLarge).contains(&Action::Retry));
        assert_eq!(imported(&success).unwrap(), success["resources"][0]);
        assert_eq!(imported(&malformed), Err(Issue::Import));
        assert_eq!(Action::for_issue(Issue::Saving), &[Action::Cancel]);
        assert!(Action::for_issue(Issue::Cancelled(true)).contains(&Action::Retry));
        assert!(
            Action::for_issue(Issue::Save(super::super::file::Failure::Conflict, true))
                .contains(&Action::Retry)
        );
    }

    #[test]
    fn queue_pressure_can_retry_the_same_size_without_enqueuing_over_limit() {
        let (send, pending) = std::sync::mpsc::sync_channel(1);
        send.try_send("busy").unwrap();
        let size = Some(ATTACHMENT_LIMIT);
        assert_eq!(
            submit(size, || send.try_send("capture").is_ok()),
            Err(Issue::Import)
        );
        assert_eq!(pending.try_recv(), Ok("busy"));
        assert_eq!(submit(size, || send.try_send("capture").is_ok()), Ok(()));
        assert_eq!(pending.try_recv(), Ok("capture"));
        assert_eq!(
            submit(Some(ATTACHMENT_LIMIT + 1), || panic!("must not enqueue")),
            Err(Issue::TooLarge)
        );
    }

    #[test]
    fn timed_out_paint_selects_explicit_native_actions() {
        let now = Instant::now();
        let deadline = now + Duration::from_millis(10);
        assert_eq!(
            Paint::state(true, false, false, deadline, now),
            Paint::Waiting
        );
        assert_eq!(Paint::state(true, true, false, deadline, now), Paint::Ready);
        assert_eq!(
            Paint::state(true, false, false, deadline, deadline),
            Paint::Fallback
        );
        assert_eq!(
            Paint::state(true, true, false, deadline, deadline),
            Paint::Fallback
        );
        assert_eq!(
            Paint::state(true, true, true, deadline, deadline),
            Paint::Ready
        );
        assert_eq!(
            Paint::state(false, true, false, deadline, now),
            Paint::Fallback
        );
        assert_eq!(
            Action::for_issue(Issue::TooLarge),
            &[Action::Discard, Action::Save]
        );
    }
}
