use super::{Action, Current, Island, card::Presentation};
use serde_json::{Value, json};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Page {
    All,
    Parameter(usize),
    Output,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Pick {
    Toggle(usize),
    Choice(usize, usize),
    Output(usize),
}

#[derive(Clone, Default)]
pub(super) struct Options {
    parameters: Vec<Value>,
    output: Option<Value>,
    outputs: Vec<&'static str>,
}

impl Options {
    pub fn new(parameters: &Value, output: Option<&Value>, cursor: bool) -> Self {
        let parameters = parameters.as_array().cloned().unwrap_or_default();
        let mut options = Self {
            parameters,
            output: output.cloned(),
            outputs: Vec::new(),
        };
        if let Some(output) = options.output.as_mut() {
            let current = output["value"].as_str();
            options.outputs = [
                "panel",
                "card",
                "replaceSelection",
                "insertAfterSelection",
                "insertAtCursor",
                "copy",
            ]
            .into_iter()
            .filter(|value| match *value {
                "replaceSelection" | "insertAfterSelection" => output["selection"] == true,
                "insertAtCursor" => cursor || current == Some(value),
                _ => true,
            })
            .collect();
            if current.is_none_or(|value| !options.outputs.contains(&value)) {
                output["value"] = json!("card");
            }
        }
        options
    }

    pub(super) fn safe_menu(parameters: &Value, output: &Value, may_write: bool) -> Self {
        let mut option = Self::new(parameters, Some(output), may_write);
        if !may_write {
            option
                .outputs
                .retain(|value| matches!(*value, "panel" | "card" | "copy"));
            if let Some(output) = option.output.as_mut()
                && output["value"]
                    .as_str()
                    .is_none_or(|value| !option.outputs.contains(&value))
            {
                output["value"] = json!("card");
            }
        }
        option
    }

    pub(super) fn parameters_empty(&self) -> bool {
        self.parameters.is_empty()
    }

    pub fn is_empty(&self) -> bool {
        self.parameters.is_empty() && self.output.is_none()
    }

    pub fn arguments(&self) -> Value {
        let mut choices = json!({});
        let mut toggles = json!({});
        for option in &self.parameters {
            let Some(key) = option["key"].as_str() else {
                continue;
            };
            match option["kind"].as_str() {
                Some("choice") if option["value"].as_str().is_some_and(|v| !v.is_empty()) => {
                    choices[key] = option["value"].clone();
                }
                Some("toggle") => toggles[key] = option["value"].clone(),
                _ => {}
            }
        }
        let mut arguments = json!({"choices":choices,"toggles":toggles});
        if let Some(output) = &self.output {
            arguments["output"] = output["value"].clone();
        }
        arguments
    }

    pub fn pick(&mut self, selection: Pick) -> bool {
        let (current, next) = match selection {
            Pick::Toggle(index) => {
                let Some(option) = self
                    .parameters
                    .get_mut(index)
                    .filter(|v| v["kind"] == "toggle")
                else {
                    return false;
                };
                let next = json!(option["value"] != true);
                (&mut option["value"], next)
            }
            Pick::Choice(index, item) => {
                let Some(option) = self
                    .parameters
                    .get_mut(index)
                    .filter(|v| v["kind"] == "choice")
                else {
                    return false;
                };
                let Some(choice) = option["options"].get(item) else {
                    return false;
                };
                let next = choice["value"].clone();
                (&mut option["value"], next)
            }
            Pick::Output(index) => {
                let Some((output, value)) = self.output.as_mut().zip(self.outputs.get(index))
                else {
                    return false;
                };
                (&mut output["value"], json!(value))
            }
        };
        if *current == next {
            return false;
        }
        *current = next;
        true
    }

    pub fn rows(&self, ui: &mut Presentation, page: Page, editing_review: bool) {
        let group = match page {
            Page::All => ui.text("Options", "选项"),
            Page::Parameter(index) => Some(index)
                .and_then(|index| self.parameters.get(index))
                .and_then(|o| o["label"].as_str())
                .unwrap_or_default()
                .to_owned(),
            Page::Output => ui.text("Output", "输出"),
        };
        match page {
            Page::All => {
                for (index, option) in self.parameters.iter().enumerate() {
                    let label = option["label"].as_str().unwrap_or_default();
                    match option["kind"].as_str() {
                        Some("choice") => {
                            let selected = option["options"].as_array().and_then(|values| {
                                values.iter().find(|v| v["value"] == option["value"])
                            });
                            let value = selected.map_or("", choice_label);
                            ui.row(&group, label, value, Action::Browse(Page::Parameter(index)));
                        }
                        Some("toggle") => {
                            let value = if option["value"] == true {
                                ui.text("On", "开启")
                            } else {
                                ui.text("Off", "关闭")
                            };
                            ui.row(&group, label, &value, Action::Pick(Pick::Toggle(index)));
                        }
                        Some("input") if !editing_review => ui.row(
                            &group,
                            label,
                            &ui.text("Fill in Atd", "在 Atd 填写"),
                            Action::RunOptions(true),
                        ),
                        _ => {}
                    }
                }
                if let Some(output) = &self.output {
                    let title = ui.text("Output", "输出");
                    let choice = output_label(output["value"].as_str().unwrap_or_default(), ui.zh);
                    ui.row(&group, &title, choice, Action::Browse(Page::Output));
                }
            }
            Page::Parameter(index) => {
                if let Some(option) = self.parameters.get(index)
                    && let Some(items) = option["options"].as_array()
                {
                    for (item, choice) in items.iter().enumerate() {
                        let label = choice_label(choice);
                        let selected = choice["value"] == option["value"];
                        ui.row(
                            &group,
                            label,
                            &selection_label(ui.zh, selected, false),
                            Action::Pick(Pick::Choice(index, item)),
                        );
                    }
                }
            }
            Page::Output => {
                if let Some(output) = &self.output {
                    for (index, value) in self.outputs.iter().enumerate() {
                        let status = selection_label(
                            ui.zh,
                            output["value"] == *value,
                            output["saved"] == *value,
                        );
                        ui.row(
                            &group,
                            output_label(value, ui.zh),
                            &status,
                            Action::Pick(Pick::Output(index)),
                        );
                    }
                }
            }
        }
    }
}

fn choice_label(choice: &Value) -> &str {
    choice["label"]
        .as_str()
        .filter(|label| !label.trim().is_empty())
        .or_else(|| choice["value"].as_str())
        .unwrap_or_default()
}

fn output_label(value: &str, zh: bool) -> &'static str {
    match (value, zh) {
        ("panel", false) => "Open in Atd",
        ("panel", true) => "在 Atd 打开",
        ("card", false) => "Show on card",
        ("card", true) => "在卡片显示",
        ("replaceSelection", false) => "Replace selection",
        ("replaceSelection", true) => "替换所选文本",
        ("insertAfterSelection", false) => "Insert after selection",
        ("insertAfterSelection", true) => "插入到所选文本之后",
        ("insertAtCursor", false) => "Insert at cursor",
        ("insertAtCursor", true) => "插入到光标处",
        ("copy", false) => "Copy",
        ("copy", true) => "复制",
        _ => "",
    }
}

fn selection_label(zh: bool, selected: bool, saved: bool) -> String {
    match (selected, saved, zh) {
        (true, true, false) => "Selected · Default",
        (true, true, true) => "已选择 · 默认",
        (true, false, false) => "Selected",
        (true, false, true) => "已选择",
        (false, true, false) => "Default",
        (false, true, true) => "默认",
        _ => "",
    }
    .into()
}

impl Island {
    pub(super) fn pick(&self, c: &mut Current, pick: Pick) -> Result<(), String> {
        let picking = c.state["phase"] == "choose";
        let controls = if picking {
            &mut c.options
        } else {
            &mut c.review.options
        };
        let mut updated = controls.clone();
        let changed = updated.pick(pick);
        if changed {
            if picking {
                self.emit(c, json!({"action":"pick","arguments":updated.arguments()}))?;
                c.options = updated;
            } else {
                c.review.options = updated;
            }
        }
        if !matches!(pick, Pick::Toggle(_)) {
            c.option_page = Some(Page::All);
        }
        self.draw(c)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_return_every_value_and_only_offer_appropriate_output() {
        let parameters = json!([
            {"kind":"choice","key":"tone","value":"plain","options":[{"value":"plain"},{"value":"formal"}]},
            {"kind":"toggle","key":"short","value":false},
            {"kind":"input","key":"length"}
        ]);
        let mut options = Options::new(
            &parameters,
            Some(&json!({
                "value":"insertAtCursor","saved":"copy","selection":false
            })),
            false,
        );
        assert_eq!(options.outputs, ["panel", "card", "insertAtCursor", "copy"]);
        assert!(!options.pick(Pick::Choice(0, 0)));
        assert!(!options.pick(Pick::Choice(0, 50)));
        assert!(options.pick(Pick::Choice(0, 1)));
        assert!(options.pick(Pick::Toggle(1)));
        assert!(options.pick(Pick::Output(3)));
        assert_eq!(
            options.arguments(),
            json!({
                "choices":{"tone":"formal"},"toggles":{"short":true},"output":"copy"
            })
        );
    }

    #[test]
    fn non_screenshot_choice_does_not_offer_annotation_or_unauthorized_writes() {
        let options = Options::new(
            &json!([]),
            Some(&json!({
                "value":"annotate","saved":"annotate","selection":false
            })),
            false,
        );
        assert_eq!(options.outputs, ["panel", "card", "copy"]);
        assert_eq!(options.arguments()["output"], "card");
        assert!(
            Options::new(&json!([]), None, true)
                .arguments()
                .get("output")
                .is_none()
        );
    }
}
