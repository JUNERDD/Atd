use super::{
    actions::confirm,
    client::{Service, decode, string},
};
use ai_win_core::localization::Locale;
use reqwest::Method;
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    collections::HashMap,
    time::{Duration, Instant},
};
use windows::Win32::Foundation::HWND;

#[derive(Default)]
pub struct Approvals {
    declined: RefCell<HashMap<String, (String, Instant)>>,
}

impl Approvals {
    pub fn request(
        &self,
        owner: HWND,
        api: &Service,
        input: &Value,
        locale: Locale,
        active: impl Fn() -> bool,
    ) -> Result<Value, String> {
        let (route, id_key, proof_key, title_key) = match string(input, "kind")? {
            "mcpServer" => (
                "mcp",
                "serverId",
                "fingerprint",
                "windows.capabilities.approval.mcpServer",
            ),
            "pluginTrust" => (
                "plugin-trust",
                "pluginId",
                "runtimeContentHash",
                "windows.capabilities.approval.pluginTrust",
            ),
            _ => return Err("Unknown approval request".into()),
        };
        let title = locale.text(title_key).unwrap_or_default();
        let id = string(input, id_key)?;
        if id.is_empty()
            || id.len() > 193
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.:".contains(&b))
            || id == "."
            || id == ".."
        {
            return Err("Invalid approval subject".into());
        }
        let ep = match api.endpoint() {
            Ok(ep) => ep,
            Err(_) => return Ok(refused("unavailable")),
        };
        let base = format!("/v1/admin/approvals/{route}");
        let res = api.request(&ep, Method::GET, &format!("{base}/{id}"), None)?;
        if matches!(res.status().as_u16(), 400 | 404) {
            return Ok(refused("unavailable"));
        }
        let details = decode(res)?;
        if details[id_key] != id {
            return Err("Approval subject mismatch".into());
        }
        match details["state"].as_str() {
            Some("approved" | "trusted") => return Ok(json!({"approved":true})),
            Some("untrusted" | "required" | "changed") => {}
            _ => return Ok(refused("unavailable")),
        }
        let proof = string(&details, proof_key)?;
        if proof.is_empty() {
            return Err("Missing approval fingerprint".into());
        }
        let key = format!("{route}/{id}");
        self.declined
            .borrow_mut()
            .retain(|_, (_, t)| t.elapsed() < Duration::from_secs(30));
        if self
            .declined
            .borrow()
            .get(&key)
            .is_some_and(|(f, _)| f == proof)
        {
            return Ok(refused("cancelled"));
        }
        // Show the service's intent, arguments and permissions, with control characters escaped.
        // Refuse an oversized prompt instead of silently eliding what the user would authorize.
        let body = serde_json::to_string_pretty(&details).map_err(|e| e.to_string())?;
        if body.chars().count() > 8000
            || body
                .chars()
                .any(|c| matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
        {
            return Err("Approval details cannot be displayed safely".into());
        }
        if !active() {
            return Ok(refused("unavailable"));
        }
        if !confirm(owner, title, &body) {
            self.declined
                .borrow_mut()
                .insert(key, (proof.into(), Instant::now()));
            return Ok(refused("cancelled"));
        }
        if !active() || api.endpoint().ok().as_ref() != Some(&ep) {
            return Ok(refused("unavailable"));
        }
        let res = api.request(
            &ep,
            Method::POST,
            &base,
            Some(&json!({(id_key):id,(proof_key):proof,"via":"shell"})),
        )?;
        if res.status().as_u16() == 409 {
            return Ok(refused("changed"));
        }
        if !res.status().is_success() {
            return Err("The service refused this approval".into());
        }
        Ok(json!({"approved":true}))
    }
}
fn refused(reason: &str) -> Value {
    json!({"approved":false,"reason":reason})
}
