use serde_json::Value;

const MAX_MARKS: usize = 32;
const MAX_ANSWER_UNITS: usize = 1_000_000;
const MAX_MARK_TEXT: usize = 2000;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(in crate::capabilities::surfaces::capture) enum MarkKind {
    Replace,
    Step,
    Highlight,
    Box,
    Ellipse,
    Arrow,
    Spotlight,
    Mosaic,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(in crate::capabilities::surfaces::capture) struct Mark {
    pub kind: MarkKind,
    pub coords: [u32; 4],
    pub text: String,
}

pub(super) struct Update {
    pub(super) text: String,
    pub(super) output: String,
    pub(super) state: State,
    pub(super) marks: Vec<Mark>,
    pub(super) versions: Option<(u64, u64)>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum State {
    Working,
    Done,
    Stopped,
    Failed,
}

impl Update {
    pub(super) fn initial() -> Self {
        Self {
            text: String::new(),
            output: String::new(),
            state: State::Working,
            marks: Vec::new(),
            versions: None,
        }
    }

    pub(super) fn parse(value: &Value, selection: Option<[u32; 4]>) -> Option<Self> {
        let state = match value["state"].as_str()? {
            "thinking" | "streaming" => State::Working,
            "done" => State::Done,
            "stopped" => State::Stopped,
            "failed" => State::Failed,
            _ => return None,
        };
        let output = value["output"].as_str()?.to_owned();
        if !matches!(
            output.as_str(),
            "annotate"
                | "replaceSelection"
                | "insertAfterSelection"
                | "copy"
                | "card"
                | "panel"
                | "insertAtCursor"
        ) {
            return None;
        }
        let text = value["draft"]["text"]
            .as_str()
            .or_else(|| value["text"].as_str())
            .filter(|text| text.encode_utf16().count() <= MAX_ANSWER_UNITS)?
            .to_owned();
        let lead = value["result"]["lead"].as_str().unwrap_or_default();
        let text = if text.trim().is_empty() {
            lead.to_owned()
        } else {
            text
        };
        let marks = if state == State::Done
            && matches!(
                output.as_str(),
                "annotate" | "replaceSelection" | "insertAfterSelection"
            ) {
            decode_marks(&value["result"]["items"], selection, &output).unwrap_or_default()
        } else {
            Vec::new()
        };
        let versions = value["review"]["version"]
            .as_u64()
            .zip(value["review"]["count"].as_u64())
            .filter(|(version, count)| 0 < *version && version <= count && *count <= 20);
        Some(Self {
            text,
            output,
            marks,
            state,
            versions,
        })
    }
}

fn decode_marks(value: &Value, selection: Option<[u32; 4]>, output: &str) -> Option<Vec<Mark>> {
    let items = value.as_array()?;
    if items.is_empty() || items.len() > MAX_MARKS {
        return None;
    }
    items
        .iter()
        .map(|item| decode_item(item, selection, output))
        .collect()
}

fn decode_item(item: &Value, selection: Option<[u32; 4]>, output: &str) -> Option<Mark> {
    let kind = match item["tool"].as_str()? {
        "replace" if output == "replaceSelection" => MarkKind::Replace,
        "step" if output != "replaceSelection" => MarkKind::Step,
        "highlight" if output != "replaceSelection" => MarkKind::Highlight,
        "box" if output == "annotate" => MarkKind::Box,
        "ellipse" if output == "annotate" => MarkKind::Ellipse,
        "arrow" if output == "annotate" => MarkKind::Arrow,
        "spotlight" if output == "annotate" => MarkKind::Spotlight,
        "mosaic" if output == "annotate" => MarkKind::Mosaic,
        _ => return None,
    };
    if !item["phrase"].is_null() {
        return None;
    }
    let coord = |part: &Value| part.as_u64().filter(|v| *v <= 1000).map(|v| v as u32);
    let rect = &item["coords"];
    let point = &item["point"];
    let coords = if !item["paragraph"].is_null() {
        if item["paragraph"] != "p1" || !rect.is_null() || !point.is_null() {
            return None;
        }
        selection?
    } else if !rect.is_null() && point.is_null() {
        if matches!(kind, MarkKind::Replace | MarkKind::Highlight) {
            return None;
        }
        [
            coord(&rect["x1"])?,
            coord(&rect["y1"])?,
            coord(&rect["x2"])?,
            coord(&rect["y2"])?,
        ]
    } else if !point.is_null() && rect.is_null() && kind == MarkKind::Step {
        let x = coord(&point["x"])?;
        let y = coord(&point["y"])?;
        [x, y, x, y]
    } else {
        return None;
    };
    let [left, top, right, bottom] = coords;
    let shape_valid = match kind {
        MarkKind::Step => true,
        MarkKind::Arrow => left != right || top != bottom,
        _ => left < right && top < bottom,
    };
    let text = item["text"].as_str()?.replace('\r', "");
    if !shape_valid
        || text.encode_utf16().count() > MAX_MARK_TEXT
        || (kind == MarkKind::Replace && text.trim().is_empty())
        || text
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
    {
        return None;
    }
    Some(Mark { kind, coords, text })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn applies_only_complete_actions_to_bound_paragraphs_or_valid_image_coordinates() {
        let rectangle = [10, 20, 60, 70];
        let bounds = Some(rectangle);
        let mut progress = json!({
            "state":"done", "output":"replaceSelection", "text":"",
            "result":{"lead":"Replacement", "items":[{"tool":"replace","paragraph":"p1","text":"Example"}]},
        });
        assert_eq!(
            Update::parse(&progress, bounds).unwrap().marks[0].coords,
            rectangle
        );
        assert!(Update::parse(&progress, None).unwrap().marks.is_empty());
        progress["result"]["items"][0]["paragraph"] = json!("unbound");
        assert!(Update::parse(&progress, bounds).unwrap().marks.is_empty());
        progress["result"]["items"][0]["paragraph"] = json!("p1");
        progress["state"] = json!("streaming");
        assert!(Update::parse(&progress, bounds).unwrap().marks.is_empty());
    }

    #[test]
    fn rejects_an_entire_batch_if_any_mark_is_ambiguous() {
        let marks = json!([
            {"tool":"step","point":{"x":11,"y":24},"text":"Example"},
            {"tool":"mosaic","coords":{"x1":15,"y1":14,"x2":14,"y2":25},"text":""}
        ]);
        assert!(decode_marks(&marks, None, "annotate").is_none());
        let valid =
            json!([{"tool":"arrow","coords":{"x1":800,"y1":600,"x2":100,"y2":700},"text":""}]);
        assert_eq!(
            decode_marks(&valid, None, "annotate").unwrap()[0].coords,
            [800, 600, 100, 700]
        );
    }
}
