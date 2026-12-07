//! Shared typed `ActionOutcome` and `ActionResult` builder unifying delivery accounting
//! across native UIA/foreground, managed browser, and selected Chrome engines.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verification {
    Absent,
    Held,
    Unmet,
    Failed,
    /// Used by engines whose write step confirmed execution without a separate postcondition check
    /// (managed browser non-postcondition writes and selected Chrome `moved` viewport scrolls).
    UncheckedPartial,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DispatchStatus {
    NotDispatched,
    Dispatched,
    Settled,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EffectStatus {
    None,
    Partial,
    Verified,
    Unknown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RetryPolicy {
    Safe,
    AfterReview,
    Never,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DeliveryChannel {
    Background,
    Foreground,
}

/// Typed `actionResult.result` payload shared across native, managed browser, and selected Chrome.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionResult {
    pub action_id: String,
    pub dispatch: DispatchStatus,
    pub effect: EffectStatus,
    pub retry: RetryPolicy,
    pub completed_steps: usize,
    pub evidence: Vec<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stopped_at: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delivery: Option<DeliveryChannel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub invalidated: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disturbances: Option<Vec<Value>>,
}

impl ActionResult {
    pub fn to_value(&self) -> Value {
        serde_json::to_value(self).expect("serializable ActionResult")
    }

    pub fn into_reply_value(self) -> Value {
        json!({
            "kind": "actionResult",
            "result": self,
        })
    }

    /// Canonical settled viewport-scroll result for a selected Chrome tab.
    pub fn chrome_scroll_settled(action_id: impl Into<String>, moved: bool) -> Self {
        let summary = if moved {
            "Scrolled the selected Chrome page."
        } else {
            "The selected Chrome page is at its scroll boundary."
        };
        let mut outcome = ActionOutcome::default();
        outcome.record_viewport_scroll(moved);
        let verification = if moved {
            Verification::UncheckedPartial
        } else {
            Verification::Absent
        };
        let mut result = outcome.build(action_id, verification, false);
        result.evidence = vec![json!({"kind": "text", "summary": summary})];
        result.delivery = Some(DeliveryChannel::Background);
        result.route = Some("script".into());
        result.invalidated = Some("observation".into());
        result
    }

    /// Canonical unconfirmed-dispatch result when a selected Chrome scroll stops before receipt.
    pub fn chrome_scroll_unconfirmed(action_id: impl Into<String>, error: Value) -> Self {
        let mut outcome = ActionOutcome::default();
        outcome.record_step(false, true, false);
        let mut result = outcome.build(action_id, Verification::Absent, true);
        result.stopped_at = Some(0);
        result.error = Some(error);
        result.delivery = Some(DeliveryChannel::Background);
        result.route = Some("script".into());
        result.invalidated = Some("observation".into());
        result
    }
}

/// Step-level delivery accumulator computing [`ActionResult`] across all Computer Use engines.
#[derive(Clone, Debug, Default)]
pub struct ActionOutcome {
    completed: usize,
    confirmed: usize,
    unknown: bool,
    non_business: bool,
    business: bool,
}

impl ActionOutcome {
    pub fn completed_steps(&self) -> usize {
        self.completed
    }

    pub fn has_writes_or_uncertainty(&self) -> bool {
        self.confirmed > 0 || self.unknown || self.non_business || self.business
    }

    /// Records an action step (`writes = false` for non-mutating steps like native `scroll`).
    pub fn record_step(&mut self, business: bool, writes: bool, confirmed: bool) {
        if confirmed {
            self.completed += 1;
            self.confirmed += 1;
        } else {
            self.unknown = true;
        }
        if business {
            self.business = true;
        } else if writes {
            self.non_business = true;
        }
    }

    /// Records a settled viewport scroll (settling dispatch while marking writes only when `moved`).
    pub fn record_viewport_scroll(&mut self, moved: bool) {
        self.completed += 1;
        self.confirmed += 1;
        if moved {
            self.non_business = true;
        }
    }

    /// Records a completed read/wait step that did not dispatch target mutations.
    pub fn record_completed_read(&mut self) {
        self.completed += 1;
    }

    pub fn set_completed_steps(&mut self, completed: usize) {
        self.completed = completed;
    }

    pub fn build(
        &self,
        action_id: impl Into<String>,
        verification: Verification,
        stopped: bool,
    ) -> ActionResult {
        let dispatch = if self.unknown {
            DispatchStatus::Dispatched
        } else if self.confirmed == 0 {
            DispatchStatus::NotDispatched
        } else {
            DispatchStatus::Settled
        };
        let writes = self.non_business || self.business;
        let effect = match (writes, self.unknown, stopped, verification) {
            (_, false, false, Verification::Held) => EffectStatus::Verified,
            (false, _, _, _) => EffectStatus::None,
            (true, true, _, _) => EffectStatus::Unknown,
            (true, false, _, Verification::Unmet | Verification::UncheckedPartial)
            | (true, false, true, Verification::Absent) => EffectStatus::Partial,
            _ => EffectStatus::Unknown,
        };
        let retry = if self.business {
            RetryPolicy::Never
        } else if self.non_business {
            RetryPolicy::AfterReview
        } else {
            RetryPolicy::Safe
        };
        ActionResult {
            action_id: action_id.into(),
            dispatch,
            effect,
            retry,
            completed_steps: self.completed,
            evidence: Vec::new(),
            error: None,
            stopped_at: None,
            delivery: None,
            route: None,
            invalidated: None,
            disturbances: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_consistent_browser_and_chrome_scroll_outcomes() {
        let moved = ActionResult::chrome_scroll_settled("act-1", true);
        assert_eq!(moved.dispatch, DispatchStatus::Settled);
        assert_eq!(moved.effect, EffectStatus::Partial);
        assert_eq!(moved.retry, RetryPolicy::AfterReview);
        assert_eq!(moved.completed_steps, 1);

        let boundary = ActionResult::chrome_scroll_settled("act-2", false);
        assert_eq!(boundary.dispatch, DispatchStatus::Settled);
        assert_eq!(boundary.effect, EffectStatus::None);
        assert_eq!(boundary.retry, RetryPolicy::Safe);

        let unconfirmed =
            ActionResult::chrome_scroll_unconfirmed("act-3", json!({"code": "cancelled"}));
        assert_eq!(unconfirmed.dispatch, DispatchStatus::Dispatched);
        assert_eq!(unconfirmed.effect, EffectStatus::Unknown);
        assert_eq!(unconfirmed.retry, RetryPolicy::AfterReview);
        assert_eq!(unconfirmed.completed_steps, 0);
        assert_eq!(unconfirmed.stopped_at, Some(0));
    }
}
