use serde::{Deserialize, Serialize};

// WinNT ACE_HEADER.AceFlags bits. For a file only object inheritance applies. For a
// directory an object-only ACE passes through as inherit-only for its file descendants.
pub(crate) const OBJECT: u32 = 1;
pub(crate) const CONTAINER: u32 = 2;
pub(crate) const NO_PROPAGATE: u32 = 4;
pub(crate) const INHERIT_ONLY: u32 = 8;
pub(crate) const INHERITED: u32 = 16;

pub(crate) fn child_flags(flags: u32, directory: bool) -> Option<u32> {
    let objects = flags & OBJECT != 0;
    let containers = flags & CONTAINER != 0;
    let propagate = flags & NO_PROPAGATE == 0;
    if (!directory && !objects) || (directory && !(containers || (objects && propagate))) {
        return None;
    }
    let mut child = INHERITED;
    if directory && propagate {
        child |= flags & (OBJECT | CONTAINER);
        if !containers {
            child |= INHERIT_ONLY;
        }
    }
    Some(child)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum LowSource {
    Direct,
    Inherited,
}

impl LowSource {
    fn flags(self, directory: bool) -> u32 {
        let direct = if directory { OBJECT | CONTAINER } else { 0 };
        match self {
            Self::Direct => direct,
            Self::Inherited => direct | INHERITED,
        }
    }
}

/// Imported objects with no lease provenance retain their own MIC throughout shared admission.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum MicOwner {
    #[default]
    Lease,
    Host,
    Relinquished,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct Label(pub(in crate::acl) Vec<Ace>);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(in crate::acl) struct Ace {
    pub(in crate::acl) flags: u32,
    pub(in crate::acl) mask: u32,
    pub(in crate::acl) sid: String,
}

impl Label {
    pub(crate) fn direct_low(directory: bool) -> Self {
        Self(vec![Ace {
            flags: LowSource::Direct.flags(directory),
            mask: 1, // SYSTEM_MANDATORY_LABEL_NO_WRITE_UP
            sid: "S-1-16-4096".into(),
        }])
    }

    pub(crate) fn low_source(&self, directory: bool) -> Option<LowSource> {
        let [ace] = self.0.as_slice() else {
            return None;
        };
        if ace.sid != "S-1-16-4096" || ace.mask != 1 {
            return None;
        }
        [LowSource::Direct, LowSource::Inherited]
            .into_iter()
            .find(|source| ace.flags == source.flags(directory))
    }

    /// Older records lack a per-object source. Match only an exact temporary ACE, and only
    /// after the caller independently proved ownership via the group marker or a member ACE.
    pub(crate) fn matches_low(&self, directory: bool, expected: Option<LowSource>) -> bool {
        self.low_source(directory)
            .is_some_and(|actual| expected.is_none_or(|source| actual == source))
    }

    pub(crate) fn can_share(
        &self,
        directory: bool,
        expected: Option<LowSource>,
        owner: MicOwner,
    ) -> bool {
        match owner {
            MicOwner::Host => true,
            MicOwner::Relinquished => false,
            MicOwner::Lease => expected.is_some() && self.matches_low(directory, expected),
        }
    }

    pub(in crate::acl) fn is_legacy_empty_transition(&self, original: &Self) -> bool {
        original.0.is_empty()
            && matches!(self.0.as_slice(), [ace]
                if ace.sid == "S-1-16-8192" && ace.mask == 1 && ace.flags == 0)
    }

    pub(crate) fn recover_inherited(
        &self,
        current_parent: &Self,
        marked_child: Option<&Self>,
        directory: bool,
        legacy_medium: bool,
    ) -> Option<Self> {
        let child = marked_child?;
        let original = self.inherited(directory);
        ((child.matches_low(directory, Some(LowSource::Inherited))
            || (legacy_medium && child.is_legacy_empty_transition(&original)))
            && original == current_parent.inherited(directory))
        .then_some(original)
    }

    pub(crate) fn inherited(&self, directory: bool) -> Self {
        Self(
            self.0
                .iter()
                .filter_map(|ace| {
                    child_flags(ace.flags, directory).map(|flags| Ace {
                        flags,
                        ..ace.clone()
                    })
                })
                .collect(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn integrity_label_inheritance_distinguishes_files_and_directories() {
        assert_eq!(child_flags(0, true), None);
        assert_eq!(child_flags(0, false), None);
        assert_eq!(child_flags(CONTAINER, false), None);
        assert_eq!(child_flags(CONTAINER, true), Some(INHERITED | CONTAINER));
        assert_eq!(
            child_flags(OBJECT | CONTAINER, true),
            Some(INHERITED | OBJECT | CONTAINER)
        );
        let through = child_flags(OBJECT, true).unwrap();
        assert_eq!(through, INHERITED | INHERIT_ONLY | OBJECT);
        assert_eq!(child_flags(through, false), Some(INHERITED));
        assert_eq!(child_flags(OBJECT | NO_PROPAGATE, true), None);
        assert_eq!(child_flags(OBJECT | NO_PROPAGATE, false), Some(INHERITED));
        assert_eq!(child_flags(CONTAINER | NO_PROPAGATE, true), Some(INHERITED));
        assert_eq!(child_flags(INHERITED, true), None);
    }

    #[test]
    fn direct_and_inherited_low_are_distinct_for_both_object_kinds() {
        let parent = Label::direct_low(true);
        for directory in [true, false] {
            for (label, source) in [
                (Label::direct_low(directory), LowSource::Direct),
                (parent.inherited(directory), LowSource::Inherited),
            ] {
                assert_eq!(label.low_source(directory), Some(source));
                assert!(label.matches_low(directory, None));
                for candidate in [LowSource::Direct, LowSource::Inherited] {
                    assert_eq!(
                        label.matches_low(directory, Some(candidate)),
                        candidate == source
                    );
                }
            }
        }
    }

    #[test]
    fn admission_requires_known_ownership_and_never_reclaims_a_relinquished_label() {
        let current = Label::direct_low(false);
        assert!(current.can_share(false, Some(LowSource::Direct), MicOwner::Lease));
        assert!(!current.can_share(false, Some(LowSource::Inherited), MicOwner::Lease));
        assert!(!current.can_share(false, None, MicOwner::Lease));
        assert!(Label::default().can_share(false, None, MicOwner::Host));
        assert!(!current.can_share(false, Some(LowSource::Direct), MicOwner::Relinquished));
    }

    fn medium(flags: u32) -> Label {
        Label(vec![Ace {
            flags,
            mask: 1,
            sid: "S-1-16-8192".into(),
        }])
    }

    #[test]
    fn non_inheriting_parent_edit_leaves_temp_children_recoverable_at_every_depth() {
        let original = Label::default();
        let current = medium(0);
        let temporary = Label::direct_low(true);
        let file = temporary.inherited(false);
        let directory = temporary.inherited(true);
        assert_eq!(
            original.recover_inherited(&current, Some(&file), false, false),
            Some(original.clone())
        );
        let restored = original
            .recover_inherited(&current, Some(&directory), true, false)
            .unwrap();
        assert_eq!(restored, original);
        assert_eq!(
            restored.recover_inherited(&restored, Some(&file), false, false),
            Some(original.clone())
        );
        assert_eq!(current, medium(0));
    }

    #[test]
    fn natural_inheritance_must_agree_for_the_specific_child_type() {
        let original = Label::default();
        let current = medium(CONTAINER | NO_PROPAGATE);
        let temporary = Label::direct_low(true);
        assert_eq!(
            original.recover_inherited(&current, Some(&temporary.inherited(false)), false, false),
            Some(original.clone())
        );
        assert_eq!(
            original.recover_inherited(&current, Some(&temporary.inherited(true)), true, false),
            None
        );
        let original = medium(OBJECT | CONTAINER);
        let current = medium(OBJECT | NO_PROPAGATE);
        assert_eq!(
            original.recover_inherited(&current, Some(&temporary.inherited(false)), false, false),
            Some(original.inherited(false))
        );
        assert_eq!(
            original.recover_inherited(&current, Some(&temporary.inherited(true)), true, false),
            None
        );
    }

    #[test]
    fn exact_inherited_low_requires_group_provenance_and_agreement() {
        let original = Label::default();
        let temporary = Label::direct_low(true);
        let inherited = temporary.inherited(false);
        for (current, child, marked) in [
            (original.clone(), inherited.clone(), false),
            (original.clone(), Label::direct_low(false), true),
            (original.clone(), medium(INHERITED), true),
            // A new file can inherit a legitimate Low with the same bits as the temporary ACE.
            (temporary, inherited, true),
        ] {
            assert_eq!(
                original.recover_inherited(&current, marked.then_some(&child), false, false),
                None
            );
        }
    }

    #[test]
    fn medium_transition_requires_lease_proof_and_a_legacy_empty_baseline() {
        let original = Label::default();
        let child = medium(0);
        for (marked, legacy) in [(false, true), (true, false), (true, true)] {
            assert_eq!(
                original.recover_inherited(&original, marked.then_some(&child), false, legacy),
                (marked && legacy).then_some(original.clone())
            );
        }
        let original = medium(OBJECT);
        assert_eq!(
            original.recover_inherited(&original, Some(&child), false, true),
            None
        );
    }

    #[test]
    fn edited_flags_sid_mask_or_ace_count_are_preserved() {
        for directory in [true, false] {
            let original = Label::direct_low(directory);
            let mut edit = original.clone();
            edit.0[0].flags |= NO_PROPAGATE;
            assert!(!edit.matches_low(directory, None));
            let mut edit = original.clone();
            edit.0[0].mask |= 2;
            assert!(!edit.matches_low(directory, None));
            let mut edit = original.clone();
            edit.0[0].sid = "S-1-16-8192".into();
            assert!(!edit.matches_low(directory, None));
            let mut edit = original.clone();
            edit.0.extend(original.0);
            assert!(!edit.matches_low(directory, None));
        }
    }
}
