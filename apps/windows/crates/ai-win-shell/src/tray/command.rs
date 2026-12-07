use super::{PANEL, Tray};
use ai_win_core::{capabilities::surfaces::DocumentToken, localization::Locale};
use ai_win_relay::Endpoint;
use reqwest::Method;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::time::Instant;
use windows::{
    Win32::UI::WindowsAndMessaging::{
        IDOK, MB_DEFBUTTON2, MB_ICONQUESTION, MB_OKCANCEL, MessageBoxW,
    },
    core::HSTRING,
};

use crate::capabilities::client::{Service, decode};

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct Candidate {
    pub plugin: String,
    pub command: String,
}

pub(super) struct Pending {
    ticket: Instant,
    document: DocumentToken,
    candidate: Candidate,
    approved: Option<Binding>,
}

#[derive(Debug, Eq, PartialEq)]
pub(super) struct Binding {
    plugin_name: String,
    command_name: String,
    command_revision: [u8; 32],
}

pub(super) fn lookup(
    service: &Service,
    endpoint: &Endpoint,
    candidate: &Candidate,
) -> Option<Binding> {
    let get = |route: &str| decode(service.request(endpoint, Method::GET, route, None).ok()?).ok();
    let status = get("/v1/status-items")?;
    if !has_contribution(&status, candidate) {
        return None;
    }
    let plugin = get(&format!("/v1/plugins/{}", candidate.plugin))?;
    let cmd = get(&format!("/v1/commands/{}", candidate.command))?;
    binding(&plugin["plugin"], &cmd["command"], candidate)
}

fn has_contribution(status: &Value, candidate: &Candidate) -> bool {
    status["items"].as_array().is_some_and(|items| {
        items.iter().any(|item| {
            item["pluginId"] == candidate.plugin && item["commandId"] == candidate.command
        })
    })
}

fn binding(plugin: &Value, command: &Value, candidate: &Candidate) -> Option<Binding> {
    if plugin["enabled"] != true
        || command["enabled"] != true
        || plugin["id"] != candidate.plugin
        || command["pluginId"] != candidate.plugin
        || command["id"] != candidate.command
    {
        return None;
    }
    let display = plugin["displayName"]
        .as_str()
        .filter(|name| !name.trim().is_empty())
        .or_else(|| plugin["name"].as_str())?;
    let plugin_name = shown_name(display)?;
    let command_name = shown_name(command["name"].as_str()?)?;
    let mut definition = command.as_object()?.clone();
    definition.remove("lastArguments");
    let encoded = serde_json::to_vec(&(definition, &plugin["revision"])).ok()?;
    Some(Binding {
        plugin_name,
        command_name,
        command_revision: Sha256::digest(encoded).into(),
    })
}

fn shown_name(name: &str) -> Option<String> {
    let clean: String = name
        .chars()
        .filter(|ch| {
            !ch.is_control()
                && !matches!(ch, '\u{061c}' | '\u{200e}' | '\u{200f}'
            | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .take(256)
        .collect();
    (!clean.trim().is_empty()).then_some(clean)
}

impl Tray {
    pub(super) fn inspect_command(&self, document: DocumentToken, candidate: Candidate) {
        if self.pending_command.borrow().is_some() {
            return;
        }
        let Some((endpoint, generation)) = self.relay.endpoint().zip(self.connection.get()) else {
            return;
        };
        let ticket = Instant::now();
        if self
            .worker
            .as_ref()
            .is_some_and(|worker| worker.inspect(endpoint, generation, ticket, candidate.clone()))
        {
            self.pending_command.replace(Some(Pending {
                ticket,
                document,
                candidate,
                approved: None,
            }));
        }
    }

    pub(super) fn command_ready(
        &self,
        endpoint: &Endpoint,
        generation: u64,
        ticket: Instant,
        binding: Option<Binding>,
    ) {
        if self
            .pending_command
            .borrow()
            .as_ref()
            .is_none_or(|pending| pending.ticket != ticket)
        {
            return;
        }
        let Some(mut pending) = self.pending_command.take() else {
            return;
        };
        let Some(binding) = binding else { return };
        if !self.current_command(&pending, endpoint, generation) {
            return;
        }
        if let Some(approved) = pending.approved.as_ref() {
            if approved == &binding {
                let _ = self.windows.show(PANEL, true);
                let _ = self.windows.send(
                    pending.document,
                    "shortcut.command",
                    json!({"id":pending.candidate.command}),
                );
            }
            return;
        }
        // Shell callbacks are window messages. They can request this dialog, but only its
        // affirmative result can enqueue a second authenticated check.
        if self.confirm_command(&pending.candidate, &binding)
            && self.current_command(&pending, endpoint, generation)
            && self.worker.as_ref().is_some_and(|worker| {
                worker.inspect(
                    endpoint.clone(),
                    generation,
                    ticket,
                    pending.candidate.clone(),
                )
            })
        {
            pending.approved = Some(binding);
            self.pending_command.replace(Some(pending));
        }
    }

    pub(super) fn discard_command(&self, ticket: Instant) {
        if self
            .pending_command
            .borrow()
            .as_ref()
            .is_some_and(|pending| pending.ticket == ticket)
        {
            self.pending_command.take();
        }
    }

    fn current_command(&self, pending: &Pending, endpoint: &Endpoint, generation: u64) -> bool {
        self.connection.get() == Some(generation)
            && self.relay.endpoint().as_ref() == Some(endpoint)
            && self.windows.document(PANEL) == Some(pending.document)
            && self.desired.borrow().iter().any(|item| {
                item.id == pending.candidate.plugin
                    && item.command.as_ref() == Some(&pending.candidate.command)
            })
    }

    fn confirm_command(&self, candidate: &Candidate, binding: &Binding) -> bool {
        let Ok(panel) = self.windows.owner(PANEL) else {
            return false;
        };
        let (title, body) = match self.windows.locale() {
            Locale::English => (
                "Run plugin command?",
                format!(
                    "Plugin: {} ({})\nCommand: {} ({})",
                    binding.plugin_name, candidate.plugin, binding.command_name, candidate.command,
                ),
            ),
            Locale::SimplifiedChinese => (
                "运行插件指令？",
                format!(
                    "插件：{}（{}）\n指令：{}（{}）",
                    binding.plugin_name, candidate.plugin, binding.command_name, candidate.command,
                ),
            ),
        };
        self.windows
            .tray_dialog(|| {
                // SAFETY: The panel HWND and both UTF-16 strings live through the native prompt.
                unsafe {
                    MessageBoxW(
                        Some(panel.hwnd),
                        &HSTRING::from(body),
                        &HSTRING::from(title),
                        MB_OKCANCEL | MB_DEFBUTTON2 | MB_ICONQUESTION,
                    )
                }
            })
            .is_ok_and(|chosen| chosen == IDOK)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requires_current_enabled_plugin_command_and_rechecks_definition() {
        let item = Candidate {
            plugin: "fixture-plugin".into(),
            command: "fixture-command".into(),
        };
        let rows = json!({"items":[{"pluginId":"fixture-plugin","commandId":"fixture-command"}]});
        assert!(has_contribution(&rows, &item));
        assert!(!has_contribution(
            &json!({"items":[{"pluginId":"different","commandId":"fixture-command"}]}),
            &item
        ));
        let plugin = json!({"id":"fixture-plugin","enabled":true,"name":"Plugin"});
        let mut command = json!({"id":"fixture-command","pluginId":"fixture-plugin","enabled":true,
            "name":"Fixture command","revision":1,"instructions":"Initial definition"});
        let initial = binding(&plugin, &command, &item).unwrap();
        command["lastArguments"] = json!({"ignored":"mutable history"});
        assert_eq!(binding(&plugin, &command, &item), Some(initial));
        let before = binding(&plugin, &command, &item);
        command["instructions"] = json!("Changed definition");
        assert_ne!(binding(&plugin, &command, &item), before);
        command["enabled"] = json!(false);
        assert!(binding(&plugin, &command, &item).is_none());
        assert_eq!(
            shown_name("legit\u{202e}\nname").as_deref(),
            Some("legitname")
        );
    }
}
