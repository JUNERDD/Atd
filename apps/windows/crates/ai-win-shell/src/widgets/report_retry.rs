use std::time::{Duration, Instant};

pub(super) struct ReportRetry<T>(Option<(T, Instant)>);

impl<T: PartialEq> ReportRetry<T> {
    pub(super) fn new() -> Self {
        Self(None)
    }

    pub(super) fn failed(&mut self, value: T, now: Instant) {
        self.0 = Some((value, now + Duration::from_secs(5)));
    }

    pub(super) fn clear(&mut self) {
        self.0 = None;
    }

    pub(super) fn allows(&self, value: &T, now: Instant) -> bool {
        self.0
            .as_ref()
            .is_none_or(|(failed, next)| value != failed || now >= *next)
    }
}

#[cfg(test)]
#[test]
fn selecting_the_same_pin_cannot_bypass_report_backoff() {
    let now = Instant::now();
    let same = [("fixture", "today", "systemMedium")];
    let changed = [("fixture", "today", "systemLarge")];
    let mut retry = ReportRetry::new();
    retry.failed(same, now);
    assert!(!retry.allows(&same, now + Duration::from_millis(512)));
    assert!(retry.allows(&changed, now + Duration::from_millis(512)));
    assert!(retry.allows(&same, now + Duration::from_secs(5)));
    retry.clear();
    assert!(retry.allows(&same, now));
}
