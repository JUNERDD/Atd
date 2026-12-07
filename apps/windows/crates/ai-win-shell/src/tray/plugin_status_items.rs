use ai_win_core::bridge::generated::native::StatusItemsSetParams;
use std::collections::HashSet;

use super::model::{Symbol, symbol};

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct Item {
    pub id: String,
    pub tip: String,
    pub symbol: Symbol,
    pub command: Option<String>,
}

pub(super) fn items(params: StatusItemsSetParams) -> Vec<Item> {
    let mut seen = HashSet::new();
    params
        .items
        .0
        .into_iter()
        .filter_map(|entry| {
            let id = entry.id.0;
            if !seen.insert(id.clone()) {
                return None;
            }
            let label = entry.label.0;
            let tip = entry
                .title
                .filter(|title| title.0 != label)
                .map_or_else(|| label.clone(), |title| format!("{label} · {}", title.0));
            Some(Item {
                id,
                tip,
                symbol: symbol(entry.symbol.as_ref().map(|name| name.0.as_str())),
                command: entry.command_id.map(|id| id.0),
            })
        })
        .collect()
}
