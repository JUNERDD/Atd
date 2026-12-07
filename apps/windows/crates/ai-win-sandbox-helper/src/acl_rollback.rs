use super::{Root, shared::Active, visit};
use crate::{
    acl_object::{Id, Label, LowSource, Marker, MicOwner, Object, parse_sid, sid_text},
    policy::invalid,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    io,
    path::{Path, PathBuf},
};
use windows_sys::Win32::Security::PSID;

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Plan {
    pub(super) sid: String,
    pub(super) captured: u64,
    #[serde(default)]
    pub(super) direct_labels: bool,
    pub(super) roots: Vec<Anchor>,
    pub(super) entries: Vec<Entry>,
    #[serde(skip)]
    pub(super) joining: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Anchor {
    pub(super) path: PathBuf,
    pub(super) id: Id,
    pub(super) write: bool,
    #[serde(skip)]
    pub(super) joining: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) group: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Entry {
    pub(super) path: PathBuf,
    pub(super) id: Id,
    pub(super) label: Option<Label>,
    // Published with the original label before the first MIC write on this identity.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) low_source: Option<LowSource>,
    #[serde(default)]
    pub(super) mic_owner: MicOwner,
    #[serde(skip)]
    pub(super) lower: bool,
    #[serde(skip)]
    pub(super) marked: bool,
    #[serde(skip)]
    pub(super) directory: bool,
    #[serde(skip)]
    pub(super) covered: bool,
}

impl Plan {
    pub(super) fn capture(
        roots: &[Root],
        sid: PSID,
        active: &BTreeMap<Id, Active>,
        alive: impl Fn() -> io::Result<()>,
    ) -> io::Result<Self> {
        Self::observe(roots.iter(), sid, active, false, alive)
    }

    pub(super) fn missing(
        &self,
        roots: &[Root],
        sid: PSID,
        active: &BTreeMap<Id, Active>,
        alive: impl Fn() -> io::Result<()>,
    ) -> io::Result<Self> {
        let mut snapshot = Self::observe(
            roots.iter().filter(|root| root.write),
            sid,
            active,
            true,
            alive,
        )?;
        for root in &mut snapshot.roots {
            root.group = self
                .roots
                .iter()
                .find(|known| known.id == root.id)
                .and_then(|known| known.group.clone());
        }
        Ok(snapshot)
    }

    pub(super) fn any_missing(&self) -> bool {
        self.entries.iter().any(|entry| !entry.covered)
    }

    fn observe<'a>(
        roots: impl Iterator<Item = &'a Root>,
        sid: PSID,
        active: &BTreeMap<Id, Active>,
        check_grant: bool,
        alive: impl Fn() -> io::Result<()>,
    ) -> io::Result<Self> {
        let mut plan = Self {
            sid: sid_text(sid)?,
            direct_labels: true,
            // NTFS FILETIME counts 100 ns intervals from 1601-01-01.
            captured: 116_444_736_000_000_000
                + (std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map_err(io::Error::other)?
                    .as_nanos()
                    / 100) as u64,
            roots: Vec::new(),
            entries: Vec::new(),
            joining: false,
        };
        let mut seen = BTreeSet::new();
        for root in roots {
            let peer = active.get(&root.object.id()).filter(|_| root.write);
            plan.roots.push(Anchor {
                path: root.path.clone(),
                id: root.object.id(),
                write: root.write,
                group: peer.map(|peer| peer.group.clone()),
                joining: peer.is_some(),
            });
            let mut save = |path: &Path, object: &Object| -> io::Result<()> {
                alive()?;
                if seen.insert(object.id()) {
                    let has_grant = check_grant && object.has_grant(sid)?;
                    let label = root.write.then(|| object.label()).transpose()?;
                    let covered =
                        has_grant && peer.map_or(Ok(true), |peer| peer.marker.present(object))?;
                    plan.entries.push(Entry {
                        path: path.to_owned(),
                        id: object.id(),
                        marked: has_grant
                            || peer.map_or(Ok(false), |group| group.marked(object))?,
                        directory: object.directory(),
                        covered,
                        low_source: root.write.then_some(LowSource::Direct),
                        mic_owner: MicOwner::Lease,
                        lower: root.write,
                        label,
                    });
                }
                Ok(())
            };
            save(&root.path, &root.object)?;
            if root.object.directory() {
                visit(&root.path, root.write, &mut save)?;
            }
        }
        Ok(plan)
    }

    pub(super) fn conflicts(&self, requested: &[Root]) -> bool {
        self.roots.iter().any(|old| {
            requested.iter().any(|new| {
                (new.write || old.write)
                    && super::overlap(&old.path, &new.path)
                    && !(old.group.is_some()
                        && old.write
                        && new.write
                        && old.id == new.object.id()
                        && old.path == new.path)
            })
        })
    }
}

#[derive(Clone, Copy)]
struct SavedLabel<'a> {
    label: &'a Label,
    source: Option<LowSource>,
    owner: MicOwner,
}

impl<'a> SavedLabel<'a> {
    fn recovery(self) -> Option<(&'a Label, Option<LowSource>)> {
        (self.owner == MicOwner::Lease).then_some((self.label, self.source))
    }
}

type Originals<'a> = BTreeMap<Id, SavedLabel<'a>>;

pub(super) fn restore(plan: &Plan, restore_mic: bool) -> io::Result<()> {
    if !plan.sid.starts_with("S-1-15-2-") {
        return Err(invalid("invalid sandbox recovery SID"));
    }
    let sid = parse_sid(&plan.sid)?;
    let pre_group = plan.roots.iter().all(|root| root.group.is_none());
    let originals = plan
        .entries
        .iter()
        .filter(|_| restore_mic)
        .filter_map(|entry| {
            Some((
                entry.id,
                SavedLabel {
                    label: entry.label.as_ref()?,
                    source: entry.low_source.or(pre_group.then_some(LowSource::Direct)),
                    owner: entry.mic_owner,
                },
            ))
        })
        .collect::<BTreeMap<_, _>>();
    let marker = plan
        .roots
        .first()
        .filter(|_| restore_mic)
        .and_then(|root| root.group.as_deref())
        .map(Marker::new)
        .transpose()?;
    let mut first = None;
    for entry in &plan.entries {
        remember(
            &mut first,
            (|| {
                if let Some(object) = Object::reopen(&entry.path, entry.id, entry.label.is_some())?
                {
                    revoke(
                        &object,
                        sid.0,
                        marker.as_ref(),
                        originals.get(&entry.id).and_then(|saved| saved.recovery()),
                        !plan.direct_labels,
                    )?;
                }
                Ok(())
            })(),
        );
    }
    // Read access was explicit on the captured objects and did not propagate to new files.
    for root in plan.roots.iter().filter(|root| root.write) {
        remember(
            &mut first,
            (|| {
                if let Some(object) = Object::reopen(&root.path, root.id, root.write)?
                    && object.traversable()
                {
                    tree::restore(
                        object,
                        sid.0,
                        &originals,
                        marker.as_ref(),
                        !plan.direct_labels,
                    )?;
                }
                Ok(())
            })(),
        );
    }
    first.map_or(Ok(()), Err)
}

fn remember(first: &mut Option<io::Error>, result: io::Result<()>) {
    if let Err(error) = result {
        first.get_or_insert(error);
    }
}

// A file ID identifies the object, never ownership of its current MIC. A retry after
// successful per-object cleanup must preserve later edits, including on pre-marker journals.
fn revoke(
    object: &Object,
    sid: PSID,
    marker: Option<&Marker>,
    original: Option<(&Label, Option<LowSource>)>,
    legacy_medium: bool,
) -> io::Result<()> {
    let granted = object.has_grant(sid)?;
    if let Some((label, source)) = original
        && (granted || marker.map_or(Ok(false), |group| group.present(object))?)
    {
        object.recover_label(label, source, legacy_medium)?;
    }
    if granted {
        object.revoke(sid)?;
    }
    if let Some(marker) = marker {
        marker.clear(object)?;
    }
    Ok(())
}

#[path = "acl_grant.rs"]
mod grant;
#[path = "acl_restore_tree.rs"]
mod tree;
