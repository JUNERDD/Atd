use super::{
    journal,
    rollback::{Anchor, Entry, Plan, restore},
};
use crate::{
    acl::object::{Id, Label, LowSource, Marker, MicOwner, Object, parse_sid},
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
            extend(directory, &mut plan.entries, root)?;
            plan.joining = true;
        } else {
            journal::publish(&baseline_path(directory, root)?, &portion(plan, root))?;
        }
    }
    Ok(())
}

pub(super) fn extend_baselines(directory: &Path, snapshot: &mut Plan) -> io::Result<()> {
    for root in snapshot.roots.iter().filter(|root| root.write) {
        extend(directory, &mut snapshot.entries, root)?;
    }
    Ok(())
}

fn extend(directory: &Path, entries: &mut [Entry], root: &Anchor) -> io::Result<()> {
    let mut baseline = load(directory, root)?;
    let known: BTreeMap<_, _> = baseline
        .entries
        .iter()
        .enumerate()
        .map(|(index, entry)| (entry.id, index))
        .collect();
    let mut parents = BTreeMap::new();
    let mut additions = Vec::new();
    // Capture visits pinned directories before their children. An identity first seen by a
    // later lease may already carry our temporary Low MIC; derive its ordinary inheritance
    // from the original parent, including custom mandatory policies.
    for entry in entries
        .iter_mut()
        .filter(|entry| entry.path.starts_with(&root.path))
    {
        let observed = entry
            .label
            .as_ref()
            .ok_or_else(|| invalid("missing writable ACL label"))?;
        let label = if let Some(index) = known.get(&entry.id) {
            let saved = &baseline.entries[*index];
            if !observed.can_share(entry.directory, saved.low_source, saved.mic_owner) {
                return refuse_changed_label(directory, root, entry.id);
            }
            entry.mic_owner = saved.mic_owner;
            entry.low_source = saved.low_source;
            entry.lower = false;
            saved
                .label
                .clone()
                .ok_or_else(|| invalid("missing shared ACL baseline label"))?
        } else {
            let (parent, owner): &(Label, MicOwner) = entry
                .path
                .parent()
                .and_then(|path| parents.get(path))
                .ok_or_else(|| invalid("missing shared ACL parent baseline"))?;
            let original = if entry.marked && *owner == MicOwner::Lease {
                if observed.low_source(entry.directory) != Some(LowSource::Inherited) {
                    return Err(invalid(
                        "active sandbox descendant has an independent integrity label",
                    ));
                }
                entry.low_source = Some(LowSource::Inherited);
                entry.lower = false;
                parent.inherited(entry.directory)
            } else {
                // A move into an active root does not give us ownership of its existing MIC.
                // No MIC write is pending if a later file open, marker or SID grant fails.
                entry.mic_owner = MicOwner::Host;
                entry.low_source = None;
                entry.lower = false;
                observed.clone()
            };
            additions.push(Entry {
                label: Some(original.clone()),
                ..entry.clone()
            });
            original
        };
        if entry.directory {
            parents.insert(entry.path.clone(), (label, entry.mic_owner));
        }
    }
    if !additions.is_empty() {
        baseline.entries.extend(additions);
        journal::write_record(&baseline_path(directory, root)?, &baseline, true)?;
    }
    Ok(())
}

pub(super) fn refuse_changed_label(directory: &Path, root: &Anchor, id: Id) -> io::Result<()> {
    let mut baseline = load(directory, root)?;
    let saved = baseline
        .entries
        .iter_mut()
        .find(|entry| entry.id == id)
        .ok_or_else(|| invalid("missing changed sandbox label identity"))?;
    if saved.low_source.is_some() && saved.mic_owner == MicOwner::Lease {
        // Persist the transfer before refusing. A later host ACE can be identical to our
        // former Low and must still survive recovery, including edits observed during grant.
        saved.mic_owner = MicOwner::Relinquished;
        journal::write_record(&baseline_path(directory, root)?, &baseline, true)?;
    }
    Err(invalid(
        "active sandbox integrity label changed or its source is unknown",
    ))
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
