use super::{Action, Current, Island, card::Presentation};
use ai_win_core::localization::Locale;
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
            Page::All => ui.text("commandReview.key.options").to_owned(),
            Page::Parameter(index) => Some(index)
                .and_then(|index| self.parameters.get(index))
                .and_then(|o| o["label"].as_str())
                .unwrap_or_default()
                .to_owned(),
            Page::Output => ui.text("windows.island.options.output").to_owned(),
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
                                ui.text("windows.common.on")
                            } else {
                                ui.text("windows.common.off")
                            };
                            ui.row(&group, label, value, Action::Pick(Pick::Toggle(index)));
                        }
                        Some("input") if !editing_review => ui.row(
                            &group,
                            label,
                            ui.text("commandOptions.edit"),
                            Action::RunOptions(true),
                        ),
                        _ => {}
                    }
                }
                if let Some(output) = &self.output {
                    let title = ui.text("windows.island.options.output");
                    let choice =
                        output_label(output["value"].as_str().unwrap_or_default(), ui.locale);
                    ui.row(&group, title, choice, Action::Browse(Page::Output));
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
                            selection_label(ui.locale, selected, false),
                            Action::Pick(Pick::Choice(index, item)),
                        );
                    }
                }
            }
            Page::Output => {
                if let Some(output) = &self.output {
                    for (index, value) in self.outputs.iter().enumerate() {
                        let status = selection_label(
                            ui.locale,
                            output["value"] == *value,
                            output["saved"] == *value,
                        );
                        ui.row(
                            &group,
                            output_label(value, ui.locale),
                            status,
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

fn output_label(value: &str, locale: Locale) -> &'static str {
    let key = match value {
        "panel" => "commandOptions.output.panel",
        "card" => "commandOptions.output.card",
        "replaceSelection" => "commandOptions.output.replaceSelection",
        "insertAfterSelection" => "commandOptions.output.insertAfterSelection",
        "insertAtCursor" => "commandOptions.output.insertAtCursor",
        "copy" => "commandOptions.output.copy",
        _ => return "",
    };
    locale.text(key).unwrap_or_default()
}

fn selection_label(locale: Locale, selected: bool, saved: bool) -> &'static str {
    let key = match (selected, saved) {
        (true, true) => "windows.island.options.selectedDefault",
        (true, false) => "windows.island.options.selected",
        (false, true) => "windows.island.options.default",
        _ => return "",
    };
    locale.text(key).unwrap_or_default()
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
