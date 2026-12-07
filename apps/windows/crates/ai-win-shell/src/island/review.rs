use super::{Action, card::Presentation, options::Options};
use crate::app::module_windows::overlays::{Content, Input, ReviewSegment};
use ai_win_core::localization::Locale;
use serde_json::{Value, json};

const MAX_VERSIONS: u64 = 20;

#[derive(Default)]
pub(super) struct Review {
    pub options: Options,
    base: Value,
    chips: Vec<usize>,
}

impl Review {
    pub fn new(state: &Value) -> Self {
        let options = Options::new(&state["options"], None, false);
        Self {
            base: options.arguments(),
            options,
            chips: Vec::new(),
        }
    }

    pub fn toggle(&mut self, state: &Value, chip: usize) -> bool {
        if state["adjustments"]
            .get(chip)
            .and_then(Value::as_str)
            .is_none()
        {
            return false;
        }
        if let Some(index) = self.chips.iter().position(|old| *old == chip) {
            self.chips.remove(index);
        } else {
            self.chips.push(chip);
        }
        true
    }

    pub fn adjustment(&self, state: &Value, text: &str) -> Option<Value> {
        let text = text.trim();
        if text.encode_utf16().count() > 2000 {
            return None;
        }
        let adjustments: Vec<_> = self
            .chips
            .iter()
            .filter_map(|i| state["adjustments"].get(i)?.as_str())
            .collect();
        let chosen = self.options.arguments();
        let changed = self.base != chosen;
        if text.is_empty() && adjustments.is_empty() && !changed {
            return None;
        }
        let mut result = json!({"text":text,"adjustments":adjustments});
        if changed {
            result["arguments"] = chosen;
        }
        Some(result)
    }
}

pub(super) fn same_page(old: &Value, next: &Value) -> bool {
    ["version", "count", "pending", "options", "adjustments"]
        .iter()
        .all(|key| old[key] == next[key])
}

fn versions(review: &Value) -> Option<(u64, u64, u64)> {
    let version = review["version"].as_u64()?;
    let count = review["count"].as_u64()?;
    if !(1..=MAX_VERSIONS).contains(&count) || version == 0 {
        return None;
    }
    let last = (count + u64::from(pending(review))).min(MAX_VERSIONS);
    (version <= last).then_some((version, count, last))
}

pub(super) fn pending(review: &Value) -> bool {
    matches!(
        review["pending"].as_str(),
        Some("regenerate" | "adjust" | "options")
    )
}

pub(super) fn answer_is_kept(review: &Value) -> bool {
    review.is_null() || versions(review).is_some_and(|(version, count, _)| version <= count)
}

pub(super) fn render(
    ui: &mut Presentation,
    draft: &Review,
    state: &Value,
    awaiting: bool,
) -> Result<(), String> {
    let review = &state["review"];
    let (version, count, last) = versions(review).ok_or("Invalid review version.")?;
    let preview = version > count;
    let phase = seeking(review, ui.locale);
    let title = if preview {
        phase.to_owned()
    } else if count > 1 || pending(review) {
        format!("{version} / {last}")
    } else {
        String::new()
    };
    if !title.is_empty() {
        ui.card.title.push_str(" · ");
        ui.card.title.push_str(&title);
    }
    if version > 1 {
        ui.button(
            ui.text("windows.common.previousVersion"),
            Action::Event(json!({"action":"version","version":version-1})),
            false,
            false,
        );
    }
    if version < last {
        ui.button(
            ui.text("windows.common.nextVersion"),
            Action::Event(json!({"action":"version","version":version+1})),
            false,
            false,
        );
    }
    if pending(review) {
        ui.button(
            ui.text("commandReview.stop"),
            Action::event("stop"),
            false,
            false,
        );
    } else if count < MAX_VERSIONS && !awaiting {
        if !draft.options.is_empty() {
            let options = review["summary"]
                .as_str()
                .unwrap_or_else(|| ui.text("commandReview.key.options"));
            ui.button(
                options,
                Action::Browse(super::options::Page::All),
                false,
                false,
            );
        }
        if let Some(adjustments) = review["adjustments"].as_array() {
            for (index, chip) in adjustments.iter().filter_map(Value::as_str).enumerate() {
                let mut label = chip.to_owned();
                if draft.chips.contains(&index) {
                    label.insert_str(0, "✓ ");
                }
                ui.button(&label, Action::Adjustment(index), false, false);
            }
        }
        ui.button(
            ui.text("commandReview.regenerate"),
            Action::event("regenerate"),
            false,
            false,
        );
        ui.input = Some(Input {
            submit_index: ui.actions.len(),
            placeholder: ui.text("windows.island.review.requestChange").into(),
        });
        ui.button(
            ui.text("windows.island.review.adjust"),
            Action::SubmitAdjustment,
            true,
            false,
        );
        ui.height += 56;
    }
    let source = review["source"].as_str().map(str::to_owned);
    let changes = if preview || source.is_none() {
        Vec::new()
    } else {
        segments(
            &review["changes"],
            state["answer"].as_str().unwrap_or_default(),
        )
    };
    ui.content = Content::Review {
        source,
        changes,
        note: state["note"].as_str().map(str::to_owned),
    };
    Ok(())
}

fn seeking(state: &Value, locale: Locale) -> &'static str {
    let key = match state["pending"].as_str() {
        Some("regenerate") => "commandReview.pending.regenerate",
        Some("adjust") => "commandReview.pending.adjust",
        Some("options") => "commandReview.pending.options",
        _ => return "",
    };
    locale.text(key).unwrap_or_default()
}

fn segments(changes: &Value, answer: &str) -> Vec<ReviewSegment> {
    let Some(changes) = changes.as_array().filter(|items| items.len() <= 4000) else {
        return vec![];
    };
    let mut answer = answer;
    let mut segments = Vec::with_capacity(changes.len());
    for change in changes {
        let Some((kind, text)) = change["kind"].as_str().zip(change["text"].as_str()) else {
            return vec![];
        };
        if !matches!(kind, "same" | "insert" | "delete") {
            return vec![];
        }
        if kind != "delete" {
            let Some(rest) = answer.strip_prefix(text) else {
                return vec![];
            };
            answer = rest;
        }
        segments.push(ReviewSegment {
            kind: kind.to_owned(),
            text: text.to_owned(),
        });
    }
    if answer.is_empty() { segments } else { vec![] }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pending_page_is_not_writable_but_prior_versions_still_are() {
        let mut review = json!({"pending":"adjust","version":3,"count":2});
        assert_eq!(versions(&review), Some((3, 2, 3)));
        assert!(!answer_is_kept(&review));
        review["version"] = json!(2);
        assert_eq!(versions(&review), Some((2, 2, 3)));
        assert!(answer_is_kept(&review));
        review["version"] = json!(4);
        assert_eq!(versions(&review), None);
    }

    #[test]
    fn adjustment_contains_only_current_selected_chips_and_changed_values() {
        let state = json!({"adjustments":["shorter","clearer"],"options":[
            {"kind":"toggle","key":"friendly","value":false}
        ]});
        let mut review = Review::new(&state);
        assert!(review.adjustment(&state, "  ").is_none());
        assert!(review.toggle(&state, 1));
        assert!(!review.toggle(&state, 2));
        assert!(review.toggle(&state, 0));
        assert!(review.options.pick(super::super::options::Pick::Toggle(0)));
        assert_eq!(
            review.adjustment(&state, " preserve names "),
            Some(json!({
                "text":"preserve names", "adjustments":["clearer","shorter"],
                "arguments":{"choices":{},"toggles":{"friendly":true}}
            }))
        );
    }

    #[test]
    fn displayed_marked_answer_must_match_the_trusted_card_answer() {
        let changes = json!([
            {"kind":"same","text":"One "},
            {"kind":"delete","text":"hare"},
            {"kind":"insert","text":"rabbit"}
        ]);
        assert_eq!(segments(&changes, "One rabbit").len(), 3);
        assert!(segments(&changes, "One horse").is_empty());
    }
}
