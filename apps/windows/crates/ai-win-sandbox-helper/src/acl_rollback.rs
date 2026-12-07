use super::{Root, visit};
use crate::{
    acl_object::{Id, Label, Object, parse_sid, sid_text},
    policy::invalid,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    path::{Path, PathBuf},
};
use windows_sys::Win32::Security::PSID;

#[derive(Serialize, Deserialize)]
pub(super) struct Plan {
    sid: String,
    captured: u64,
    roots: Vec<Anchor>,
    entries: Vec<Entry>,
}

#[derive(Serialize, Deserialize)]
struct Anchor {
    path: PathBuf,
    id: Id,
    write: bool,
}

#[derive(Serialize, Deserialize)]
struct Entry {
    path: PathBuf,
    id: Id,
    label: Option<Label>,
}

impl Plan {
    pub(super) fn capture(
        roots: &[Root],
        sid: PSID,
        alive: impl Fn() -> io::Result<()>,
    ) -> io::Result<Self> {
        let mut plan = Self {
            sid: sid_text(sid)?,
            // NTFS FILETIME counts 100 ns intervals from 1601-01-01.
            captured: 116_444_736_000_000_000
                + (std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map_err(io::Error::other)?
                    .as_nanos()
                    / 100) as u64,
            roots: Vec::new(),
            entries: Vec::new(),
        };
        let mut seen = BTreeSet::new();
        for root in roots {
            plan.roots.push(Anchor {
                path: root.path.clone(),
                id: root.object.id(),
                write: root.write,
            });
            let mut save = |path: &Path, object: &Object| -> io::Result<()> {
                alive()?;
                if seen.insert(object.id()) {
                    plan.entries.push(Entry {
                        path: path.to_owned(),
                        id: object.id(),
                        label: root.write.then(|| object.label()).transpose()?,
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

    pub(super) fn grant(
        &self,
        sid: PSID,
        mut alive: impl FnMut() -> io::Result<()>,
    ) -> io::Result<()> {
        for entry in &self.entries {
            alive()?;
            let Some(object) = Object::open_for_update(&entry.path, entry.label.is_some(), false)?
            else {
                return Err(invalid("sandbox file changed before grant"));
            };
            if object.id() != entry.id {
                return Err(invalid("sandbox file identity changed before grant"));
            }
            if let Some(expected) = &entry.label
                && &object.label()? != expected
            {
                return Err(invalid("sandbox integrity label changed before grant"));
            }
            // The run-specific SID serves as a marker during idempotent recovery. Record *all*
            // originals durably before adding the first ACE; always add the ACE before lowering MIC.
            object.grant(sid, entry.label.is_some())?;
            if entry.label.is_some() {
                object.set_low()?;
            }
        }
        Ok(())
    }

    pub(super) fn conflicts(&self, requested: &[(PathBuf, bool)]) -> bool {
        self.roots.iter().any(|old| {
            requested
                .iter()
                .any(|(new, write)| (*write || old.write) && super::overlap(&old.path, new))
        })
    }
}

fn reopen(path: &Path, id: Id, write: bool) -> io::Result<Option<Object>> {
    if let Ok(Some(object)) = Object::open_for_update(path, write, true)
        && object.id() == id
    {
        return Ok(Some(object));
    }
    // The old pathname might now belong to another object. In particular SQLite and npm use
    // rename/replacement. Never apply a saved label to the replacement by pathname.
    Object::by_id(path, id, write)
}

pub(super) fn restore(plan: &Plan) -> io::Result<()> {
    if !plan.sid.starts_with("S-1-15-2-") {
        return Err(invalid("invalid sandbox recovery SID"));
    }
    let sid = parse_sid(&plan.sid)?;
    let originals = plan
        .entries
        .iter()
        .filter_map(|entry| Some((entry.id, entry.label.as_ref()?)))
        .collect::<BTreeMap<_, _>>();
    let mut first = None;
    for entry in &plan.entries {
        remember(
            &mut first,
            (|| {
                if let Some(object) = reopen(&entry.path, entry.id, entry.label.is_some())? {
                    if entry.label.is_none() {
                        object.revoke(sid.0)?;
                        return Ok(());
                    }
                    let marked = object.has_grant(sid.0)?;
                    if let Some(original) = &entry.label
                        && (marked || object.label()?.temporary_low())
                    {
                        object.restore_label(original)?;
                    }
                    if marked {
                        object.revoke(sid.0)?;
                    }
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
                if let Some(object) = reopen(&root.path, root.id, root.write)?
                    && object.traversable()
                {
                    restore_new(object, root.write, sid.0, &originals, plan.captured)?;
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

fn restore_new(
    directory: Object,
    write: bool,
    sid: PSID,
    originals: &BTreeMap<Id, &Label>,
    captured: u64,
) -> io::Result<()> {
    // Keep traversed ancestors pinned, without using the call stack for worker-created trees.
    let baseline = |object: &Object| -> io::Result<Option<Label>> {
        if !write {
            return Ok(None);
        }
        if let Some(original) = originals.get(&object.id()) {
            return Ok(Some((*original).clone()));
        }
        object.label().map(Some)
    };
    let mut first = None;
    let directory = directory.traversal_pin()?;
    let mut levels = vec![(
        fs::read_dir(directory.current_path()?)?,
        None::<Object>,
        baseline(&directory)?,
    )];
    while let Some((entries, _, parent_label)) = levels.last_mut() {
        let Some(entry) = entries.next() else {
            levels.pop();
            continue;
        };
        let next = (|| -> io::Result<_> {
            let path = entry?.path();
            let object = match Object::open_for_update(&path, write, true) {
                Ok(Some(object)) => object,
                Ok(None) => return Ok(None),
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
                Err(error) => return Err(error),
            };
            let marked = object.has_grant(sid)?;
            if let Some(parent) = parent_label {
                let known = originals.get(&object.id());
                // An ordinary new file with a protected DACL can omit our inherited ACE while its
                // MIC is still Low. Normalize that exact label only on a new, unaliased identity.
                let born_here = object.single_identity() && object.created() >= captured;
                let changed_label =
                    (known.is_some() || marked || born_here) && object.label()?.temporary_low();
                if changed_label {
                    let restored = known.map_or_else(
                        || parent.inherited(object.directory()),
                        |original| (*original).clone(),
                    );
                    object.restore_label(&restored)?;
                }
            }
            if marked {
                object.revoke(sid)?;
            }
            // Reparse leaves can inherit our metadata. SetSecurityInfo uses only the verified
            // OPEN_REPARSE_POINT handle; neither enumerate nor change their external targets.
            if object.traversable() {
                let object = object.traversal_pin()?;
                let label = baseline(&object)?;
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
