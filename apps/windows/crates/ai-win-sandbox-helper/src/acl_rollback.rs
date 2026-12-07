use super::{Root, shared::Active, visit};
use crate::{
    acl_object::{Id, Label, LowSource, Marker, MicOwner, Object, parse_sid, sid_text},
    policy::invalid,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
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

type Originals<'a> = BTreeMap<Id, Option<(&'a Label, Option<LowSource>)>>;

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
            let source = entry.low_source.or(pre_group.then_some(LowSource::Direct));
            let saved = (entry.label.as_ref()?, source);
            Some((
                entry.id,
                (entry.mic_owner == MicOwner::Lease).then_some(saved),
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
                        originals.get(&entry.id).copied().flatten(),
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
                    restore_new(
                        object,
                        restore_mic,
                        sid.0,
                        &originals,
                        marker.as_ref(),
                        plan,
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

fn restore_new(
    directory: Object,
    restore_mic: bool,
    sid: PSID,
    originals: &Originals<'_>,
    marker: Option<&Marker>,
    plan: &Plan,
) -> io::Result<()> {
    // Keep traversed ancestors pinned, without using the call stack for worker-created trees.
    let baseline = |object: &Object, parent_owned: bool| -> io::Result<Option<Label>> {
        let known = originals.get(&object.id());
        if !restore_mic || known == Some(&None) || (known.is_none() && !parent_owned) {
            return Ok(None);
        }
        let current = object.label()?;
        if let Some(&Some((original, expected))) = known
            && current.matches_low(object.directory(), expected)
            && (object.has_grant(sid)?
                || marker.map_or(Ok(false), |group| group.present(object))?)
        {
            // A previous restore attempt can fail on the parent and still visit its children.
            return Ok(Some(original.clone()));
        }
        // The parent may now carry an independent host edit that its new children inherited.
        Ok(Some(current))
    };
    let mut first = None;
    let mut levels = vec![(
        fs::read_dir(directory.current_path()?)?,
        None::<Object>,
        baseline(&directory, true)?,
    )];
    while let Some((entries, _, parent_label)) = levels.last_mut() {
        let Some(entry) = entries.next() else {
            levels.pop();
            continue;
        };
        let next = (|| -> io::Result<_> {
            let path = entry?.path();
            let object = match Object::open_for_update(&path, true, true) {
                Ok(Some(object)) => object,
                Ok(None) => return Ok(None),
                Err(error) if Object::missing(&error) => return Ok(None),
                Err(error) => return Err(error),
            };
            let inherited;
            let original = match (parent_label.as_ref(), originals.get(&object.id())) {
                (None, _) => None,
                (Some(_), Some(original)) => *original,
                (Some(parent), None) => {
                    inherited = parent.inherited(object.directory());
                    Some((&inherited, Some(LowSource::Inherited)))
                }
            };
            revoke(&object, sid, marker, original, !plan.direct_labels)?;
            // Reparse leaves can inherit our metadata. The security update uses only the verified
            // OPEN_REPARSE_POINT handle; neither enumerate nor change their external targets.
            if object.traversable() {
                let label = baseline(&object, parent_label.is_some())?;
                Ok(Some((fs::read_dir(path)?, Some(object), label)))
            } else {
                Ok(None)
            }
        })();
        match next {
            Ok(Some(level)) => levels.push(level),
            Ok(None) => {}
            Err(error) => {
                first.get_or_insert(error);
            }
        }
    }
    first.map_or(Ok(()), Err)
}

#[path = "acl_grant.rs"]
mod grant;
