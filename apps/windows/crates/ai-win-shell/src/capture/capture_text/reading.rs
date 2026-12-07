use serde_json::{Value, json};

const MAX_CAPTURE_UNITS: usize = 100_000;

pub(super) struct Reading {
    pub(super) text: String,
    pub(super) bounds: Option<[u32; 4]>,
}

impl Reading {
    pub(super) fn new(text: String, coords: [u32; 4]) -> Result<Self, String> {
        let has_text = !text.trim().is_empty();
        let [x1, y1, x2, y2] = coords;
        if has_text && (coords.iter().any(|value| *value > 1000) || x1 >= x2 || y1 >= y2) {
            return Err("The screenshot text selection is no longer valid.".into());
        }
        if text.encode_utf16().count() > MAX_CAPTURE_UNITS {
            return Err("Select less screenshot text.".into());
        }
        Ok(Self {
            text,
            bounds: has_text.then_some(coords),
        })
    }

    pub(super) fn wire(&self, file: Value, run: &str, long: bool) -> Value {
        let paragraphs = self.bounds.map_or_else(Vec::new, |[x1, y1, x2, y2]| {
            vec![json!({"id":"p1","text":self.text,"bounds":{"x1":x1,"y1":y1,"x2":x2,"y2":y2}})]
        });
        json!({
            "runId":run,
            "surface":if long { "longScreenshot" } else { "capture" },
            "scope":if self.bounds.is_some() { "picked" } else { "all" },
            "paragraphs":paragraphs,
            "files":[file],
        })
    }
}

pub(super) fn identifier(value: &str) -> bool {
    (1..=128).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_picked_range_and_image_attach_once_to_the_original_surface() {
        let selected = Reading::new("only visible words".into(), [1, 2, 300, 400]).unwrap();
        let file = json!({"id":"fixture","name":"edited.png","size":23,"type":"image/png"});
        let event = selected.wire(file.clone(), "synthetic", true);
        assert_eq!(event["surface"], "longScreenshot");
        assert_eq!(event["scope"], "picked");
        assert_eq!(event["paragraphs"][0]["text"], "only visible words");
        assert_eq!(event["files"], json!([file]));
    }

    #[test]
    fn invalid_selection_geometry_is_rejected_and_image_only_has_no_text() {
        assert!(Reading::new("synthetic".into(), [10, 20, 10, 35]).is_err());
        assert!(Reading::new("synthetic".into(), [1, 2, 1001, 30]).is_err());
        let image =
            Reading::new("".into(), [0; 4])
                .unwrap()
                .wire(json!({"id":"fixture"}), "id", false);
        assert_eq!(image["scope"], "all");
        assert_eq!(image["paragraphs"], json!([]));
    }
}
