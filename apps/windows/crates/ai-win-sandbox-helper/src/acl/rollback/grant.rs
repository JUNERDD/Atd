use super::super::shared;
use super::{Entry, Plan};
use crate::{
    acl::object::{Label, Marker, MicOwner, Object},
    policy::invalid,
};
use std::{io, path::Path};
use windows_sys::Win32::Security::PSID;

impl Plan {
    pub(in super::super) fn grant(
        &self,
        directory: &Path,
        sid: PSID,
        mut alive: impl FnMut() -> io::Result<()>,
    ) -> io::Result<()> {
        for root in &self.roots {
            let marker = root.group.as_deref().map(Marker::new).transpose()?;
            for entry in self
                .entries
                .iter()
                .filter(|entry| entry.path.starts_with(&root.path))
            {
                alive()?;
                // Only ordinary files beneath an already active shared writable root can be
                // replaced while a peer commits. The caller rescans and journals the live tree.
                let replaceable =
                    root.joining && root.write && !entry.directory && entry.path != root.path;
                let Some(object) = target(entry, replaceable)? else {
                    continue;
                };
                if let Some(expected) = &entry.label
                    && &object.label()? != expected
                {
                    if !entry.lower && entry.mic_owner == MicOwner::Lease {
                        return shared::refuse_changed_label(directory, root, entry.id);
                    }
                    return Err(invalid("sandbox integrity label changed before grant"));
                }
                if let Some(marker) = &marker {
                    marker.place(&object)?;
                }
                object.grant(sid, root.write)?;
                if entry.lower
                    && let Some(observed) = &entry.label
                {
                    object.replace_label(observed, &Label::direct_low(object.directory()))?;
                }
            }
        }
        Ok(())
    }
}

fn target(entry: &Entry, replaceable: bool) -> io::Result<Option<Object>> {
    match Object::open_for_update(&entry.path, entry.label.is_some(), false) {
        Ok(Some(object)) if object.id() == entry.id => Ok(Some(object)),
        Ok(Some(object)) if replaceable && !object.directory() => Ok(None),
        Err(error) if replaceable && Object::missing(&error) => Ok(None),
        // Only disappearance can be reconciled as an obsolete name. As in discovery and
        // recovery, ERROR_DELETE_PENDING and ACCESS_DENIED keep authority records for retry.
        Err(error) => Err(error),
        _ => Err(invalid(
            "sandbox file identity or link type changed before grant",
        )),
    }
}
