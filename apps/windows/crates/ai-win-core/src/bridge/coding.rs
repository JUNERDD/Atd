use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json, value::RawValue};

use super::{
    constraints,
    generated::{Integer, native, user_app},
};

/// The model names the operation kind, while the generated table validates each operation's
/// params before this type can reach a dispatcher.
#[derive(Debug, PartialEq)]
pub enum RendererMessage {
    Call {
        id: u64,
        method: String,
        params: Value,
    },
    Post {
        method: String,
        params: Value,
    },
}

#[derive(Debug, PartialEq)]
pub enum UserAppMessage {
    Call { method: String, params: Value },
    Post { method: String, params: Value },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BridgeError {
    InvalidEnvelope,
    UnknownOperation,
    InvalidPayload,
    InvalidId,
}

impl std::fmt::Display for BridgeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::InvalidEnvelope => "Invalid bridge envelope",
            Self::UnknownOperation => "Unknown bridge operation",
            Self::InvalidPayload => "Payload does not match the bridge contract",
            Self::InvalidId => "Invalid bridge call id",
        })
    }
}

impl std::error::Error for BridgeError {}

// Keep the params raw until the generated Serde struct has checked the exact input. Decoding
// straight to Value would collapse duplicate object members before the model can reject them.
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Call,
    Post,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RendererEnvelope<'a> {
    #[serde(rename = "type")]
    kind: Kind,
    #[serde(default, deserialize_with = "constraints::optional")]
    id: Option<Integer>,
    method: String,
    #[serde(borrow)]
    params: &'a RawValue,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UserAppEnvelope<'a> {
    #[serde(rename = "type")]
    kind: Kind,
    method: String,
    #[serde(borrow)]
    params: &'a RawValue,
}

fn decode_object<'a, T: Deserialize<'a>>(json: &'a str) -> Result<T, BridgeError> {
    if !json.trim_start().starts_with('{') {
        return Err(BridgeError::InvalidEnvelope);
    }
    serde_json::from_str(json).map_err(|_| BridgeError::InvalidEnvelope)
}

impl RendererMessage {
    pub fn decode(json: &str) -> Result<Self, BridgeError> {
        let RendererEnvelope {
            kind,
            id,
            method,
            params,
        } = decode_object(json)?;
        match (kind, id) {
            (Kind::Call, Some(id)) => Ok(Self::Call {
                id: u64::try_from(id.0)
                    .ok()
                    .filter(|id| *id != 0)
                    .ok_or(BridgeError::InvalidId)?,
                params: validate_params(native::CALLS, &method, params)?,
                method,
            }),
            (Kind::Post, None) => Ok(Self::Post {
                params: validate_params(native::POSTS, &method, params)?,
                method,
            }),
            _ => Err(BridgeError::InvalidEnvelope),
        }
    }
}

impl UserAppMessage {
    pub fn decode(json: &str) -> Result<Self, BridgeError> {
        let UserAppEnvelope {
            kind,
            method,
            params,
        } = decode_object(json)?;
        match kind {
            Kind::Call => Ok(Self::Call {
                params: validate_params(user_app::CALLS, &method, params)?,
                method,
            }),
            Kind::Post => Ok(Self::Post {
                params: validate_params(user_app::POSTS, &method, params)?,
                method,
            }),
        }
    }
}

pub fn result(id: u64, method: &str, value: Value) -> Result<Value, BridgeError> {
    if id == 0 || id > i64::MAX as u64 {
        return Err(BridgeError::InvalidId);
    }
    validate_value(native::RESULTS, method, &value)?;
    Ok(json!({ "type": "result", "id": id, "value": value }))
}

pub fn event(event: &str, payload: Value) -> Result<Value, BridgeError> {
    validate_value(native::EVENTS, event, &payload)?;
    Ok(json!({ "type": "event", "event": event, "payload": payload }))
}

pub fn error(id: u64, message: &str) -> Value {
    let max = native::ERROR_MAX_LENGTH;
    let message = message
        .char_indices()
        .nth(max)
        .map_or(message, |(end, _)| &message[..end]);
    json!({ "type": "error", "id": id, "message": message })
}

pub fn user_app_result(method: &str, value: &Value) -> Result<(), BridgeError> {
    validate_value(user_app::RESULTS, method, value)
}

#[derive(Clone, Copy)]
pub(crate) struct Validator {
    raw: fn(&str) -> bool,
    value: fn(&Value) -> bool,
}

impl Validator {
    pub(crate) const fn of<T: DeserializeOwned>() -> Self {
        Self {
            raw: |value| serde_json::from_str::<T>(value).is_ok(),
            value: |value| T::deserialize(value).is_ok(),
        }
    }
}

type Tables = &'static [&'static [(&'static str, Validator)]];

fn find(tables: Tables, name: &str) -> Result<Validator, BridgeError> {
    tables
        .iter()
        .find_map(|table| {
            table
                .binary_search_by_key(&name, |(key, _)| *key)
                .ok()
                .map(|index| table[index].1)
        })
        .ok_or(BridgeError::UnknownOperation)
}

fn validate_params(tables: Tables, name: &str, raw: &RawValue) -> Result<Value, BridgeError> {
    if !(find(tables, name)?.raw)(raw.get()) {
        return Err(BridgeError::InvalidPayload);
    }
    serde_json::from_str(raw.get()).map_err(|_| BridgeError::InvalidPayload)
}

fn validate_value(tables: Tables, name: &str, value: &Value) -> Result<(), BridgeError> {
    (find(tables, name)?.value)(value)
        .then_some(())
        .ok_or(BridgeError::InvalidPayload)
}

#[cfg(test)]
mod tests;
