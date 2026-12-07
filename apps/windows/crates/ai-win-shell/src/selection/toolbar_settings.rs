use super::monitor;
use crate::app::module_windows::Caller;
use ai_win_core::capabilities::surfaces::{DocumentToken, RendererSurface::Panel};
use serde_json::Value;

const MAX_VISIBLE_COMMANDS: usize = 5;

#[derive(Clone)]
pub(super) struct Settings {
    pub panel: DocumentToken,
    pub gesture: u8,
    pub commands: Vec<Command>,
    pub excluded: Vec<String>,
}

#[derive(Clone)]
pub(super) struct Command {
    pub id: String,
    pub label: String,
}

impl Settings {
    pub(super) fn parse(caller: &Caller, input: &Value) -> Result<Self, String> {
        let panel = caller
            .token
            .filter(|token| token.surface() == Panel)
            .ok_or("The task panel is not available.")?;
        let keys = input["activationKeys"]
            .as_array()
            .ok_or("Missing activation keys.")?;
        let mut modifiers = 0;
        for key in keys {
            let flag = match key.as_str() {
                Some("option") => monitor::ALT,
                Some("control") => monitor::CONTROL,
                Some("shift") => monitor::SHIFT,
                _ => 0,
            };
            if flag == 0 || flag & modifiers != 0 {
                modifiers = 0;
                break;
            }
            modifiers |= flag;
        }
        let gesture = if input["enabled"] == true && input["activation"] == "hold" {
            modifiers
        } else {
            0
        };
        let commands = input["commands"]
            .as_array()
            .into_iter()
            .flatten()
            .take(MAX_VISIBLE_COMMANDS)
            .filter_map(|row| {
                Some(Command {
                    id: row["id"].as_str()?.to_owned(),
                    label: row["name"].as_str()?.chars().take(64).collect(),
                })
            })
            .collect();
        let excluded = input["excludedBundleIds"]
            .as_array()
            .into_iter()
            .flatten()
            .take(100)
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect();
        Ok(Self {
            panel,
            gesture,
            commands,
            excluded,
        })
    }
}
