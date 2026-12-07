use super::{State, error, scope::Scope};
use crate::capabilities::client::{Service, decode};
use reqwest::Method;
use serde_json::Value;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Authorization {
    pub binding: String,
    pub revision: u64,
    pub hash: String,
    pub scope: Scope,
    pub task: String,
    pub run: String,
}

impl Authorization {
    pub(super) fn read(binding: &Value, scope: Scope, envelope: &Value) -> Option<Self> {
        Some(Self {
            binding: identifier(&binding["bindingId"])?.into(),
            revision: binding["revision"]
                .as_u64()
                .filter(|revision| *revision > 0)?,
            hash: binding["hash"]
                .as_str()
                .filter(|hash| {
                    hash.len() == 64
                        && hash
                            .bytes()
                            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                })?
                .into(),
            scope,
            task: identifier(&envelope["taskId"])?.into(),
            run: identifier(&envelope["runId"])?.into(),
        })
    }

    pub(super) fn current(&self, api: &Service, state: &State) -> Result<(), Value> {
        if let Some(record) = state
            .temporary
            .get(&(self.run.clone(), self.binding.clone()))
        {
            return (record == self).then_some(()).ok_or_else(changed);
        }
        self.saved(api)
    }

    pub(super) fn saved(&self, api: &Service) -> Result<(), Value> {
        let endpoint = api.endpoint().map_err(|_| unavailable())?;
        let list = decode(
            api.request(&endpoint, Method::GET, "/v1/computer", None)
                .map_err(|_| unavailable())?,
        )
        .map_err(|_| unavailable())?;
        let items = list["bindings"].as_array().ok_or_else(unavailable)?;
        items
            .iter()
            .any(|binding| self.matches_binding(binding))
            .then_some(())
            .ok_or_else(changed)
    }

    fn matches_binding(&self, binding: &Value) -> bool {
        binding["bindingId"] == self.binding
            && binding["revision"] == self.revision
            && binding["hash"] == self.hash
            && Scope::binding(binding).as_ref() == Some(&self.scope)
    }
}

pub(super) fn identifier(value: &Value) -> Option<&str> {
    value.as_str().filter(|id| {
        !id.is_empty()
            && id.len() <= 128
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    })
}

fn unavailable() -> Value {
    error(
        "hostUnavailable",
        "The browser binding authorization cannot be verified",
    )
}

fn changed() -> Value {
    error(
        "targetChanged",
        "The authorized browser binding was changed or removed",
    )
}
