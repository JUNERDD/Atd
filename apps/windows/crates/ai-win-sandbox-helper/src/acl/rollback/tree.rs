use super::{Originals, SavedLabel, remember, revoke};
use crate::acl::object::{Label, LowSource, Marker, MicOwner, Object};
use std::{fs, io};
use windows_sys::Win32::Security::PSID;

struct ParentLabels {
    original: Label,
    current: Label,
}

struct Level {
    entries: fs::ReadDir,
    object: Object,
    labels: Option<ParentLabels>,
    pending_label: Option<Label>,
    blocked: bool,
}

impl Level {
    fn open(
        object: Object,
        labels: Option<ParentLabels>,
        pending_label: Option<Label>,
    ) -> io::Result<Self> {
        Ok(Self {
            entries: fs::read_dir(object.current_path()?)?,
            object,
            labels,
            pending_label,
            blocked: false,
        })
    }
}

struct Recovery<'a> {
    sid: PSID,
    originals: &'a Originals<'a>,
    marker: Option<&'a Marker>,
    legacy_medium: bool,
}

pub(super) fn restore(
    directory: Object,
    sid: PSID,
    originals: &Originals<'_>,
    marker: Option<&Marker>,
    legacy_medium: bool,
) -> io::Result<()> {
    let recovery = Recovery {
        sid,
        originals,
        marker,
        legacy_medium,
    };
    let labels = recovery.recorded_parent(&directory)?;
    // Pin the traversed ancestors without recursion on worker-created trees.
    let mut levels = vec![Level::open(directory, labels, None)?];
    let mut first = None;
    while let Some(level) = levels.last_mut() {
        if let Some(entry) = level.entries.next() {
            match entry.and_then(|entry| recovery.child(entry, level.labels.as_ref())) {
                Ok(Some(child)) => levels.push(child),
                Ok(None) => {}
                Err(error) => {
                    level.blocked = true;
                    remember(&mut first, Err(error));
                }
            }
            continue;
        }
        let mut level = levels.pop().expect("active traversal level");
        if !level.blocked
            && let Some(label) = level.pending_label
            && let Err(error) = revoke(
                &level.object,
                sid,
                marker,
                Some((&label, Some(LowSource::Inherited))),
                legacy_medium,
            )
        {
            level.blocked = true;
            remember(&mut first, Err(error));
        }
        if level.blocked
            && let Some(parent) = levels.last_mut()
        {
            parent.blocked = true;
        }
    }
    first.map_or(Ok(()), Err)
}

impl Recovery<'_> {
    fn recorded_parent(&self, object: &Object) -> io::Result<Option<ParentLabels>> {
        let Some(saved) = self.originals.get(&object.id()) else {
            return Ok(None);
        };
        if saved.owner == MicOwner::Host {
            return Ok(None);
        }

        let mut current = object.label()?;
        if saved.owner == MicOwner::Lease
            && current.matches_low(true, saved.source)
            && self.marked(object)?
        {
            // An earlier attempt can fail on this directory before visiting its children.
            // Its exact temporary label does not describe natural inheritance.
            current = saved.label.clone();
        }
        Ok(Some(ParentLabels {
            original: saved.label.clone(),
            current,
        }))
    }

    fn child(
        &self,
        entry: fs::DirEntry,
        parent: Option<&ParentLabels>,
    ) -> io::Result<Option<Level>> {
        let object = match Object::open_for_update(&entry.path(), true, true) {
            Ok(Some(object)) => object,
            Ok(None) => return Ok(None),
            Err(error) if Object::missing(&error) => return Ok(None),
            Err(error) => return Err(error),
        };
        let saved = self.originals.get(&object.id()).copied();
        let inherited = match (parent, saved) {
            (Some(parent), None) => {
                let marked = self.marked(&object)?;
                let label = marked.then(|| object.label()).transpose()?;
                parent.original.recover_inherited(
                    &parent.current,
                    label.as_ref(),
                    object.directory(),
                    self.legacy_medium,
                )
            }
            _ => None,
        };

        // Reparse leaves can inherit our metadata. Update only the verified OPEN_REPARSE_POINT
        // handle, without enumerating or changing an external target.
        let traversable = object.traversable();
        if traversable && let Some(label) = inherited {
            // Preserve the unknown directory's provenance until its subtree has been
            // recovered. A blocked descendant can be retried with the same identity proof.
            let labels = ParentLabels {
                original: label.clone(),
                current: label.clone(),
            };
            return Level::open(object, Some(labels), Some(label)).map(Some);
        }

        let original = saved.and_then(SavedLabel::recovery).or_else(|| {
            inherited
                .as_ref()
                .map(|label| (label, Some(LowSource::Inherited)))
        });
        revoke(&object, self.sid, self.marker, original, self.legacy_medium)?;
        if traversable {
            // A recorded directory can move under an unproven ancestor. Its pinned ID has
            // its own baseline, independent of the ancestry we could not establish above it.
            let labels = self.recorded_parent(&object)?;
            return Level::open(object, labels, None).map(Some);
        }
        Ok(None)
    }

    fn marked(&self, object: &Object) -> io::Result<bool> {
        Ok(object.has_grant(self.sid)?
            || self
                .marker
                .map_or(Ok(false), |group| group.present(object))?)
    }
}
