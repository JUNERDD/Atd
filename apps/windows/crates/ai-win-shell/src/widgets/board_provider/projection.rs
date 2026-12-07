use ai_win_core::{bridge::generated::widgets::WidgetNode, localization::Locale};
use serde_json::{Value, json};

pub fn card(header: &str, view: Option<&WidgetNode>, locale: Locale) -> (String, String) {
    let mut lines = Vec::new();
    if let Some(tree) = view.and_then(|view| serde_json::to_value(view).ok()) {
        project(&tree, &mut lines);
    }
    let mut body =
        vec![json!({"type":"TextBlock","text":"${title}","weight":"Bolder","wrap":true})];
    for index in 0..lines.len() {
        body.push(json!({"type":"TextBlock","text":format!("${{line{index}}}"),"wrap":true}));
    }
    let label = locale.text("miniPanel.open").unwrap_or("Open Atd");
    let template = json!({
        "type":"AdaptiveCard","$schema":"http://adaptivecards.io/schemas/adaptive-card.json","version":"1.5",
        "body":body,"actions":[{"type":"Action.Execute","title":label,"verb":"atd.open"}],
    });
    let mut data = json!({"title":header});
    for (index, line) in lines.into_iter().enumerate() {
        data[format!("line{index}")] = Value::String(line);
    }
    (template.to_string(), data.to_string())
}

fn project(node: &Value, output: &mut Vec<String>) {
    if output.len() >= 5 {
        return;
    }
    let mut append = |value: &str| {
        if !value.trim().is_empty() && output.len() < 5 {
            // Data stays in the data object and does not become Adaptive Card markup.
            output.push(value.chars().take(200).collect());
        }
    };
    match node["type"].as_str() {
        Some("text") => append(node["text"].as_str().unwrap_or_default()),
        Some("gauge" | "progress") => append(node["label"].as_str().unwrap_or_default()),
        Some("date") => append(node["date"].as_str().unwrap_or_default()),
        Some("list") => {
            for row in node["rows"].as_array().into_iter().flatten().take(5) {
                append(row["title"].as_str().unwrap_or_default());
            }
        }
        Some("vstack" | "hstack") => {
            for child in node["children"].as_array().into_iter().flatten() {
                project(child, output);
            }
        }
        // Layered layouts, images, charts and links stay in the original app.
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn action_and_template_remain_shell_owned_when_content_is_untrusted() {
        let view = serde_json::from_value(json!({"type":"vstack","children":[
            {"type":"text","text":"${executable} <script>"},
            {"type":"link","route":"/delete","child":{"type":"text","text":"hidden"}},
            {"type":"chart","kind":"line","points":[{"x":"x","y":1}]}
        ]}))
        .unwrap();
        let (template, data) = card("App", Some(&view), Locale::English);
        assert!(!template.contains("executable"));
        assert!(!template.contains("/delete"));
        assert!(!data.contains("hidden"));
        assert!(data.contains("<script>"));
        assert!(template.contains("atd.open"));
        assert_eq!(
            serde_json::from_str::<Value>(&template).unwrap()["version"],
            "1.5"
        );
    }
}
