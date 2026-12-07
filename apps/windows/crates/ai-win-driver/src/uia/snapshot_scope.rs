use std::collections::HashMap;

pub(super) type RuntimeId = Vec<i32>;

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Metadata {
    pub pid: u32,
    pub owner_path: Vec<usize>,
    pub kind: i32,
    pub editable: bool,
    pub offscreen: bool,
    pub control: bool,
}

struct Node {
    id: RuntimeId,
    parent: Option<usize>,
    metadata: Metadata,
}

#[derive(Default)]
pub(super) struct ScopeTree {
    nodes: Vec<Node>,
    unique: HashMap<RuntimeId, Option<usize>>,
}

impl ScopeTree {
    pub(super) fn record(
        &mut self,
        id: RuntimeId,
        parent: Option<usize>,
        metadata: Metadata,
    ) -> usize {
        let index = self.nodes.len();
        self.unique
            .entry(id.clone())
            .and_modify(|entry| *entry = None)
            .or_insert(Some(index));
        self.nodes.push(Node {
            id,
            parent,
            metadata,
        });
        index
    }

    pub(super) fn confirmed_by(&self, later: &Self) -> Vec<bool> {
        let mut matches = Vec::with_capacity(self.nodes.len());
        for (index, previous) in self.nodes.iter().enumerate() {
            matches.push(self.compare(index, previous, later, &matches));
        }
        matches
            .into_iter()
            .map(|matched| matched.is_some())
            .collect()
    }

    fn compare(
        &self,
        index: usize,
        previous: &Node,
        later: &Self,
        matches: &[Option<usize>],
    ) -> Option<usize> {
        if *self.unique.get(&previous.id)? != Some(index) {
            return None;
        }
        let next_index = (*later.unique.get(&previous.id)?)?;
        let next = &later.nodes[next_index];
        let expected_parent = match previous.parent {
            Some(parent) => Some((*matches.get(parent)?)?),
            None => None,
        };
        (next.parent == expected_parent && next.metadata == previous.metadata).then_some(next_index)
    }
}
