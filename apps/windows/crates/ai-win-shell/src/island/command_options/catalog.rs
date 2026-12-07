use crate::app::module_windows::{Caller, ModuleWindows};
use ai_win_core::capabilities::surfaces::{DocumentToken, RendererSurface::Panel};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    collections::{BTreeMap, BTreeSet},
};

const MAX_COMMANDS: usize = 512;
const MAX_PARAMETERS: usize = 20;
const MAX_CHOICES: usize = 50;

thread_local! {
    static CATALOG: RefCell<Option<Catalog>> = const { RefCell::new(None) };
}

struct Catalog {
    panel: DocumentToken,
    entries: BTreeMap<String, Entry>,
}

#[derive(Clone)]
pub(in crate::capabilities::surfaces) struct Entry {
    pub id: String,
    pub name: String,
    pub parameters: Value,
    pub output: Value,
}

impl Entry {
    pub(super) fn same_definition(&self, other: &Self) -> bool {
        self.id == other.id
            && self.name == other.name
            && self.output["saved"] == other.output["saved"]
            && self.output["selection"] == other.output["selection"]
            && self
                .parameters
                .as_array()
                .zip(other.parameters.as_array())
                .is_some_and(|(a, b)| {
                    a.len() == b.len()
                        && a.iter().zip(b).all(|(a, b)| {
                            ["kind", "key", "label", "options"]
                                .into_iter()
                                .all(|field| a[field] == b[field])
                        })
                })
    }
}

pub(in crate::capabilities::surfaces) fn entry(
    windows: &ModuleWindows,
    panel: DocumentToken,
    id: &str,
) -> Option<Entry> {
    if panel.surface() != Panel || windows.document(Panel) != Some(panel) {
        return None;
    }
    CATALOG.with_borrow(|current| {
        let current = current.as_ref().filter(|catalog| catalog.panel == panel)?;
        current.entries.get(id).cloned()
    })
}

pub(in crate::capabilities::surfaces::island) fn replace(
    windows: &ModuleWindows,
    caller: &Caller,
    input: &Value,
) -> Result<Value, String> {
    let panel = caller
        .token
        .filter(|token| token.surface() == Panel && windows.admits(caller))
        .ok_or("Only the current task panel owns command options.")?;
    let entries = parse(input).ok_or("Invalid command option catalog.")?;
    CATALOG.with_borrow_mut(|current| *current = Some(Catalog { panel, entries }));
    Ok(json!({}))
}

pub(super) fn clear(panel: Option<DocumentToken>) {
    CATALOG.with_borrow_mut(|current| {
        if current
            .as_ref()
            .is_some_and(|catalog| panel.is_none_or(|panel| panel == catalog.panel))
        {
            current.take();
        }
    });
}

fn parse(input: &Value) -> Option<BTreeMap<String, Entry>> {
    let commands = input["commands"]
        .as_array()
        .filter(|rows| rows.len() <= MAX_COMMANDS)?;
    let mut entries = BTreeMap::new();
    for command in commands {
        let id = clean(&command["id"], 128)?;
        let name = clean(&command["name"], 256)?;
        let parameters = command["options"]
            .as_array()
            .filter(|items| items.len() <= MAX_PARAMETERS)?;
        let mut keys = BTreeSet::new();
        for param in parameters {
            let key = clean(&param["key"], 64)?;
            clean(&param["label"], 120)?;
            if !keys.insert(key) || !valid_parameter(param) {
                return None;
            }
        }
        if !valid_output(&command["output"]) {
            return None;
        }
        let entry = Entry {
            id: id.into(),
            name: name.into(),
            parameters: command["options"].clone(),
            output: command["output"].clone(),
        };
        if entries.insert(id.into(), entry).is_some() {
            return None;
        }
    }
    Some(entries)
}

fn valid_parameter(parameter: &Value) -> bool {
    match parameter["kind"].as_str() {
        Some("input") => true,
        Some("toggle") => parameter["value"].is_boolean(),
        Some("choice") => {
            let Some(options) = parameter["options"]
                .as_array()
                .filter(|values| !values.is_empty() && values.len() <= MAX_CHOICES)
            else {
                return false;
            };
            let mut values = BTreeSet::new();
            options.iter().all(|option| {
                option["value"]
                    .as_str()
                    .is_some_and(|value| values.insert(value))
                    && bounded_text(&option["label"], 256).is_some()
            }) && parameter["value"]
                .as_str()
                .is_some_and(|selected| selected.is_empty() || values.contains(selected))
        }
        _ => false,
    }
}

fn valid_output(output: &Value) -> bool {
    let valid = |value: &Value| {
        matches!(
            value.as_str(),
            Some(
                "panel"
                    | "card"
                    | "copy"
                    | "replaceSelection"
                    | "insertAfterSelection"
                    | "insertAtCursor"
                    | "annotate"
            )
        )
    };
    valid(&output["saved"]) && valid(&output["value"]) && output["selection"].is_boolean()
}

fn clean(value: &Value, limit: usize) -> Option<&str> {
    bounded_text(value, limit).filter(|text| !text.is_empty())
}

fn bounded_text(value: &Value, limit: usize) -> Option<&str> {
    let value = value.as_str()?;
    (value.encode_utf16().take(limit + 1).count() <= limit && !value.chars().any(char::is_control))
        .then_some(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn command() -> Value {
        json!({
            "id":"summary","name":"Summary",
            "options":[{"kind":"choice","key":"tone","label":"Tone", "value":"plain",
                "options":[{"value":"plain","label":"Plain"},{"value":"formal","label":"Formal"}]}],
            "output":{"saved":"card","value":"card","selection":true}
        })
    }

    #[test]
    fn catalog_rejects_duplicate_ids_and_unknown_choices_without_partial_update() {
        let approved = command();
        assert_eq!(parse(&json!({"commands":[approved]})).unwrap().len(), 1);
        assert!(parse(&json!({"commands":[approved, approved]})).is_none());
        let mut invalid = command();
        invalid["options"][0]["value"] = json!("unknown");
        assert!(parse(&json!({"commands":[approved, invalid]})).is_none());
    }
    #[test]
    fn catalog_accepts_optional_choices_without_a_default_and_unlabeled_values() {
        let mut optional = command();
        optional["options"][0]["value"] = json!("");
        optional["options"][0]["options"][1]["label"] = json!("");
        let entries = parse(&json!({"commands":[optional]})).unwrap();
        let options = &entries["summary"].parameters;
        assert_eq!(options[0]["value"], "");
        assert_eq!(options[0]["options"][1]["value"], "formal");
    }
}
