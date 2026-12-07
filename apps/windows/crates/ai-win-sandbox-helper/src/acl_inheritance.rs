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
pub(crate) struct Label(pub(super) Vec<Ace>);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Ace {
    pub(super) flags: u32,
    pub(super) mask: u32,
    pub(super) sid: String,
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
