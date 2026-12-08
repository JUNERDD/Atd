use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

const PERMIT_TTL: Duration = Duration::from_secs(3);
pub(crate) const MAX_PERMITTED_URLS: usize = 256;
pub(crate) const MAX_PERMITS_PER_URL: usize = 256;

/// Short-lived child-frame navigation permits keyed by target URL without fragment.
///
/// Embedded plugin surface cards share one `ai-view://plugin/<id>/<rev>/<surface>?...` document URL
/// across every mounted card, so a single URL may legitimately queue dozens of simultaneous child
/// frame navigations before `WebResourceRequested` consumes the first permit.
#[derive(Debug, Default)]
pub(crate) struct FramePermits {
    permits: HashMap<String, Vec<Instant>>,
}

impl FramePermits {
    pub fn permit(&mut self, uri: &str, now: Instant) -> bool {
        self.permits.retain(|_, times| {
            times.retain(|time| now.saturating_duration_since(*time) < PERMIT_TTL);
            !times.is_empty()
        });
        let key = without_fragment(uri);
        if let Some(times) = self.permits.get_mut(key) {
            if times.len() >= MAX_PERMITS_PER_URL {
                return false;
            }
            times.push(now);
            return true;
        }
        if self.permits.len() >= MAX_PERMITTED_URLS {
            return false;
        }
        self.permits.insert(key.to_owned(), vec![now]);
        true
    }

    pub fn consume(&mut self, uri: &str, now: Instant) -> bool {
        let key = without_fragment(uri);
        let Some(timestamps) = self.permits.get_mut(key) else {
            return false;
        };
        let mut granted = false;
        while let Some(time) = timestamps.pop() {
            if now.saturating_duration_since(time) < PERMIT_TTL {
                granted = true;
                break;
            }
        }
        if timestamps.is_empty() {
            self.permits.remove(key);
        }
        granted
    }

    pub fn clear(&mut self) {
        self.permits.clear();
    }
}

pub(crate) fn without_fragment(url: &str) -> &str {
    url.split_once('#').map_or(url, |(base, _)| base)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simultaneous_identical_plugin_surface_urls_are_permitted_past_sixteen() {
        let now = Instant::now();
        let mut permits = FramePermits::default();
        let url = "ai-view://plugin/demo-plugin/rev-1/card?theme=dark&lang=en";

        // Burst of 24 identical plugin surface cards (>16) mounted in one commit.
        for _ in 0..24 {
            assert!(permits.permit(&format!("{url}#card"), now));
        }
        for _ in 0..24 {
            assert!(permits.consume(url, now + Duration::from_millis(50)));
        }
        assert!(!permits.consume(url, now + Duration::from_millis(50)));

        // Full 256-frame burst up to MAX_PERMITS_PER_URL succeeds; permit 257 is rejected.
        for _ in 0..MAX_PERMITS_PER_URL {
            assert!(permits.permit(url, now));
        }
        assert!(!permits.permit(url, now));
        for _ in 0..MAX_PERMITS_PER_URL {
            assert!(permits.consume(url, now));
        }
        assert!(!permits.consume(url, now));
    }

    #[test]
    fn distinct_url_cap_rejects_excess_keys_without_blocking_existing_keys() {
        let now = Instant::now();
        let mut permits = FramePermits::default();

        for index in 0..MAX_PERMITTED_URLS {
            let url = format!("ai-view://view/task-1/call-{index}");
            assert!(permits.permit(&url, now));
        }
        assert!(!permits.permit("ai-view://view/task-1/call-overflow", now));

        // An already-admitted URL can still acquire another permit while 256 keys are active.
        assert!(permits.permit("ai-view://view/task-1/call-0", now));
        assert!(permits.consume("ai-view://view/task-1/call-0", now));
        assert!(permits.consume("ai-view://view/task-1/call-0", now));

        // Consuming both permits removed call-0's empty bucket, freeing a URL slot.
        assert!(permits.permit("ai-view://view/task-1/call-overflow", now));
    }

    #[test]
    fn expired_and_cleared_permits_cannot_be_consumed() {
        let now = Instant::now();
        let mut permits = FramePermits::default();
        let url = "ai-view://plugin/demo-plugin/rev-2/panel?theme=light&lang=zh-CN";

        assert!(permits.permit(url, now));
        assert!(!permits.consume(url, now + PERMIT_TTL));

        assert!(permits.permit(url, now));
        permits.clear();
        assert!(!permits.consume(url, now));
    }
}
