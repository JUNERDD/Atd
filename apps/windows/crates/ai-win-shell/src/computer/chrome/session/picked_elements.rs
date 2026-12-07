use serde_json::{Value, json};

// These are quoted descriptions of explicit picks. No selector from this request is executed.
pub(super) fn read(elements: Option<&Value>) -> Option<Vec<Value>> {
    let Some(value) = elements else {
        return Some(Vec::new());
    };
    let rows = value.as_array()?;
    if !(1..=5).contains(&rows.len()) {
        return None;
    }
    rows.iter()
        .map(|row| {
            let fields = row.as_object()?;
            if fields.len() != 3 {
                return None;
            }
            let label = field(row, "label", 1, 300)?;
            let text = field(row, "text", 0, 1000)?;
            let selector = field(row, "selector", 1, 1000)?;
            selector
                .split('>')
                .all(|step| structural_step(step.trim()))
                .then(|| json!({"label":label,"text":text,"selector":selector}))
        })
        .collect()
}

fn field<'a>(row: &'a Value, name: &str, min: usize, max: usize) -> Option<&'a str> {
    let value = row.get(name)?.as_str()?;
    ((min..=max).contains(&value.encode_utf16().count()) && !value.chars().any(char::is_control))
        .then_some(value)
}

fn structural_step(step: &str) -> bool {
    let tag = if let Some((tag, index)) = step.split_once(":nth-of-type(") {
        let Some(index) = index.strip_suffix(')') else {
            return false;
        };
        if index.starts_with('0')
            || !index.bytes().all(|b| b.is_ascii_digit())
            || index.parse::<u32>().is_err()
        {
            return false;
        }
        tag
    } else {
        step
    };
    tag.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && tag
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}
