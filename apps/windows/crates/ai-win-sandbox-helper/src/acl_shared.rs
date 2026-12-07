use super::{
    journal,
    rollback::{Anchor, Entry, Plan, restore},
};
use crate::{
    acl_object::{Id, Label, Marker, Object, parse_sid},
    appcontainer::random_id,
    capsule::is_id,
    native::Local,
    policy::invalid,
};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
struct Membership {
    sid: String,
    roots: Vec<Anchor>,
}

// Callers hold the tree transaction. A record remains a member even when its guardian has
// died: its exact worker has to exit and its SID must be revoked before dropping membership.
fn members(directory: &Path, except: Option<&Path>) -> io::Result<Vec<(Anchor, String)>> {
    let mut roots = Vec::new();
    journal::for_records(directory, "json", |path| {
        if Some(path.as_path()) != except {
            let membership: Membership = serde_json::from_reader(journal::read_record(&path)?)?;
            roots.extend(
                membership
                    .roots
                    .into_iter()
                    .map(|root| (root, membership.sid.clone())),
            );
        }
        Ok(())
    })?;
    Ok(roots)
}

pub(super) struct Active {
    pub(super) group: String,
    pub(super) marker: Marker,
    sids: Vec<Local>,
}

impl Active {
    pub(super) fn marked(&self, object: &Object) -> io::Result<bool> {
        if self.marker.present(object)? {
            return Ok(true);
        }
        for sid in &self.sids {
            if object.has_grant(sid.0)? {
                return Ok(true);
            }
        }
        Ok(false)
    }
}

pub(super) fn active(directory: &Path) -> io::Result<BTreeMap<Id, Active>> {
    let mut groups = BTreeMap::<Id, Active>::new();
    for (root, sid) in members(directory, None)? {
        let Some(group) = root.group else {
            continue;
        };
        let entry = match groups.entry(root.id) {
            std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
            std::collections::btree_map::Entry::Vacant(entry) => entry.insert(Active {
                marker: Marker::new(&group)?,
                group: group.clone(),
                sids: Vec::new(),
            }),
        };
        if entry.group != group || !sid.starts_with("S-1-15-2-") {
            return Err(invalid("inconsistent writable sandbox ACL membership"));
        }
        entry.sids.push(parse_sid(&sid)?);
    }
    Ok(groups)
}

fn baseline_path(directory: &Path, root: &Anchor) -> io::Result<PathBuf> {
    let id = root
        .group
        .as_deref()
        .filter(|id| is_id(id))
        .ok_or_else(|| invalid("invalid shared sandbox ACL baseline ID"))?;
    Ok(directory.join(format!("{id}.baseline")))
}

fn load(directory: &Path, root: &Anchor) -> io::Result<Plan> {
    let baseline: Plan =
        serde_json::from_reader(journal::read_record(&baseline_path(directory, root)?)?)?;
    if !matches!(&baseline.roots[..], [old] if old.id == root.id && old.path == root.path && old.write && old.group == root.group)
    {
        return Err(invalid("shared sandbox ACL baseline identity changed"));
    }
    Ok(baseline)
}

fn portion(plan: &Plan, root: &Anchor) -> Plan {
    Plan {
        sid: plan.sid.clone(),
        captured: plan.captured,
        direct_labels: plan.direct_labels,
        roots: vec![root.clone()],
        entries: plan
            .entries
            .iter()
            .filter(|entry| entry.path.starts_with(&root.path))
            .cloned()
            .collect(),
        joining: false,
    }
}

pub(super) fn prepare(directory: &Path, plan: &mut Plan) -> io::Result<()> {
    for n in 0..plan.roots.len() {
        if !plan.roots[n].write {
            continue;
        }
        let joining = plan.roots[n].joining;
        if !joining {
            plan.roots[n].group = Some(random_id()?);
        }
        let root = &plan.roots[n];
        if joining {
            extend(directory, plan, root)?;
            plan.joining = true;
        } else {
            journal::publish(&baseline_path(directory, root)?, &portion(plan, root))?;
        }
    }
    Ok(())
}

pub(super) fn extend_baselines(directory: &Path, snapshot: &Plan) -> io::Result<()> {
    for root in snapshot.roots.iter().filter(|root| root.write) {
        extend(directory, snapshot, root)?;
    }
    Ok(())
}

fn extend(directory: &Path, snapshot: &Plan, root: &Anchor) -> io::Result<()> {
    let mut baseline = load(directory, root)?;
    let mut originals: BTreeMap<Id, Label> = baseline
        .entries
        .iter()
        .filter_map(|entry| Some((entry.id, entry.label.clone()?)))
        .collect();
    let mut parents = BTreeMap::new();
    let mut added = false;
    // Capture visits pinned directories before their children. An identity first seen by a
    // later lease may already carry our temporary Low MIC; derive its ordinary inheritance
    // from the original parent, including custom mandatory policies.
    for entry in snapshot
        .entries
        .iter()
        .filter(|entry| entry.path.starts_with(&root.path))
    {
        let label = if let Some(label) = originals.get(&entry.id) {
            label.clone()
        } else {
            let observed = entry
                .label
                .as_ref()
                .ok_or_else(|| invalid("missing writable ACL label"))?;
            let original = if observed.temporary_low() && entry.marked {
                let parent: &Label = entry
                    .path
                    .parent()
                    .and_then(|path| parents.get(path))
                    .ok_or_else(|| invalid("missing shared ACL parent baseline"))?;
                parent.inherited(entry.directory)
            } else {
                observed.clone()
            };
            baseline.entries.push(Entry {
                label: Some(original.clone()),
                ..entry.clone()
            });
            originals.insert(entry.id, original.clone());
            added = true;
            original
        };
        if entry.directory {
            parents.insert(entry.path.clone(), label);
        }
    }
    if added {
        journal::write_record(&baseline_path(directory, root)?, &baseline, true)?;
    }
    Ok(())
}

pub(super) fn release(base: &Path, plan: &Plan) -> io::Result<()> {
    let directory = base
        .parent()
        .ok_or_else(|| invalid("missing ACL journal directory"))?;
    if plan.roots.iter().all(|root| root.group.is_none()) {
        // Read-only runs and older on-disk journals retain their original rollback semantics.
        return restore(plan, true);
    }
    let others = members(directory, Some(&base.with_extension("json")))?;
    let mut first = None;
    for root in &plan.roots {
        let result = (|| {
            if !root.write {
                return restore(&portion(plan, root), true);
            }
            let survivor = others
                .iter()
                .any(|(peer, _)| peer.group == root.group && peer.write);
            // A later member may have observed a new object before it was renamed. Every
            // departing SID must visit those known file IDs, including while another SID lives.
            let mut baseline = load(directory, root)?;
            baseline.sid.clone_from(&plan.sid);
            restore(&baseline, !survivor)
        })();
        if let Err(error) = result {
            first.get_or_insert(error);
        }
    }
    first.map_or(Ok(()), Err)
}

pub(super) fn sweep(directory: &Path) -> io::Result<()> {
    let used = members(directory, None)?
        .into_iter()
        .filter_map(|(root, _)| root.group)
        .collect::<BTreeSet<_>>();
    for entry in fs::read_dir(directory)? {
        let file = entry?.path();
        if file.extension().is_some_and(|ext| ext == "baseline")
            && let Some(id) = file
                .file_stem()
                .and_then(|stem| stem.to_str())
                .filter(|id| is_id(id))
            && !used.contains(id)
        {
            drop(journal::read_record(&file)?);
            journal::remove(&file)?;
        }
    }
    Ok(())
}
