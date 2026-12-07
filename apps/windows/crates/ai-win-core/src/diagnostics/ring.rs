use std::collections::VecDeque;
use std::time::SystemTime;

#[derive(Debug)]
pub struct InlineDecisionRing<const N: usize> {
    entries: VecDeque<(&'static str, SystemTime, bool)>,
    dropped: u64,
}

impl<const N: usize> Default for InlineDecisionRing<N> {
    fn default() -> Self {
        assert!(N > 0 && N <= 1024);
        Self {
            entries: VecDeque::with_capacity(N),
            dropped: 0,
        }
    }
}
impl<const N: usize> InlineDecisionRing<N> {
    /// Only compile-time reason codes enter the ring. Never record call arguments.
    pub fn record(&mut self, code: &'static str, anomaly: bool) {
        if self.entries.len() == N {
            self.entries.pop_front();
            self.dropped += 1;
        }
        self.entries.push_back((code, SystemTime::now(), anomaly));
    }
    pub fn summary(&self, id: &str, held: Vec<String>) -> serde_json::Value {
        use time::{OffsetDateTime, format_description::well_known::Rfc3339};
        let latest = self
            .entries
            .back()
            .and_then(|(_, t, _)| OffsetDateTime::from(*t).format(&Rfc3339).ok());
        serde_json::json!({"ringId":id,"capacity":N,"entryCount":self.entries.len(),"droppedCount":self.dropped,
            "lastEventAt":latest,"recentAnomalyCount":self.entries.iter().filter(|e|e.2).count(),"heldResources":held})
    }
}
