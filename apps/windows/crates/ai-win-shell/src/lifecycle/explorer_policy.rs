use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Kind {
    Base,
    Modern,
}

#[derive(Debug, Eq, PartialEq)]
pub(super) struct Identity {
    pub full_name: String,
    pub version: [u16; 4],
    pub kind: Kind,
}

pub(super) fn require_owner(
    publisher: &str,
    expected: Option<&str>,
    external: &Path,
    root: &Path,
    canonicalize: impl FnOnce(&Path) -> std::io::Result<PathBuf>,
) -> Result<(), String> {
    if Some(publisher) != expected {
        return Err(
            "The Atd profile is registered with a different or unverified publisher.".into(),
        );
    }
    if !external.is_absolute() {
        return Err("The registered Atd package has no absolute external location.".into());
    }
    if canonicalize(external)
        .map_err(|e| format!("Cannot resolve the registered external location: {e}"))?
        != root
    {
        return Err(format!(
            "The Atd package belongs to another install directory ({external:?})."
        ));
    }
    Ok(())
}

pub(super) fn can_deploy(current: Option<&Identity>, requested: &Identity) -> Result<bool, String> {
    match current {
        None => Ok(true),
        Some(installed) if installed == requested => Ok(false),
        Some(installed) if installed.version >= requested.version => Err(format!(
            "Cannot replace registered {} with {} at the same or an older version.",
            installed.full_name, requested.full_name
        )),
        Some(_) => Ok(true),
    }
}

pub(super) fn require_paired_variants(base: &Identity, modern: &Identity) -> Result<(), String> {
    if modern.version[..3] == base.version[..3] && modern.version[3] > base.version[3] {
        return Ok(());
    }
    Err(format!(
        "{} is not a higher-revision Explorer variant of {}.",
        modern.full_name, base.full_name
    ))
}

pub(super) fn confirm(current: Option<&Identity>, requested: &Identity) -> Result<(), String> {
    if current == Some(requested) {
        return Ok(());
    }
    let actual = current.map_or("no package", |identity| identity.full_name.as_str());
    Err(format!(
        "Expected {} ({:?}), but Windows reports {actual} ({:?}).",
        requested.full_name,
        requested.kind,
        current.map(|identity| identity.kind)
    ))
}

pub(super) fn after_modern_failure(
    observed: Result<Option<&Identity>, String>,
    error: String,
) -> Result<(), String> {
    match observed {
        Ok(Some(installed)) if installed.kind == Kind::Modern => Err(format!(
            "Modern Explorer deployment failed: {error}. Preserving registered {}.",
            installed.full_name
        )),
        Ok(_) => Ok(()),
        Err(observation) => Err(format!(
            "Modern Explorer deployment failed: {error}. Registration could not be verified: {observation}"
        )),
    }
}

pub(super) fn classic_menu(
    observed: Result<Option<Kind>, String>,
    activate: impl FnOnce() -> Result<(), String>,
) -> Result<bool, String> {
    match observed? {
        Some(Kind::Modern) => activate().map(|()| false),
        None | Some(Kind::Base) => Ok(true),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn package(revision: u16, kind: Kind) -> Identity {
        Identity {
            full_name: format!("com.junerdd.ai_1.2.3.{revision}_x64__publisher"),
            version: [1, 2, 3, revision],
            kind,
        }
    }

    #[test]
    fn only_the_requested_complete_identity_confirms_an_upgrade() {
        let prior = package(1, Kind::Modern);
        let modern = package(3, Kind::Modern);
        assert_eq!(can_deploy(Some(&prior), &modern), Ok(true));
        assert!(confirm(Some(&prior), &modern).is_err());
        assert!(confirm(None, &modern).is_err());
        assert_eq!(confirm(Some(&modern), &modern), Ok(()));
        assert_eq!(can_deploy(Some(&modern), &modern), Ok(false));
        let other_arch = Identity {
            full_name: modern.full_name.replace("x64", "arm64"),
            version: modern.version,
            kind: modern.kind,
        };
        assert!(can_deploy(Some(&other_arch), &modern).is_err());
        assert!(confirm(Some(&other_arch), &modern).is_err());
    }

    #[test]
    fn an_old_modern_archive_cannot_complete_a_new_base_installation() {
        let base = package(0, Kind::Base);
        let mut modern = package(2, Kind::Modern);
        assert_eq!(require_paired_variants(&base, &modern), Ok(()));
        modern.version[2] -= 1;
        assert!(require_paired_variants(&base, &modern).is_err());
    }

    #[test]
    fn base_only_requests_obey_version_order_and_manifest_kind() {
        let prior = package(3, Kind::Modern);
        assert!(can_deploy(Some(&prior), &package(2, Kind::Base)).is_err());
        assert!(can_deploy(Some(&prior), &package(3, Kind::Base)).is_err());
        assert!(confirm(Some(&prior), &package(3, Kind::Base)).is_err());
        assert_eq!(can_deploy(Some(&prior), &package(4, Kind::Base)), Ok(true));
    }

    #[test]
    fn failed_modern_upgrade_preserves_old_modern_and_reports_its_identity() {
        let prior = package(1, Kind::Modern);
        let base = package(2, Kind::Base);
        let error = after_modern_failure(Ok(Some(&prior)), "timeout".into()).unwrap_err();
        assert!(error.contains("timeout"));
        assert!(error.contains(&prior.full_name));
        assert_eq!(
            after_modern_failure(Ok(Some(&base)), "timeout".into()),
            Ok(())
        );
        assert_eq!(after_modern_failure(Ok(None), "unsupported".into()), Ok(()));
    }

    #[test]
    fn known_absence_and_verified_base_enable_classic_without_querying_com() {
        for state in [None, Some(Kind::Base)] {
            assert_eq!(
                classic_menu(Ok(state), || panic!("COM was queried")),
                Ok(true)
            );
        }
        assert_eq!(classic_menu(Ok(Some(Kind::Modern)), || Ok(())), Ok(false));
    }

    #[test]
    fn registration_ownership_requires_both_publisher_and_canonical_external_root() {
        let a = std::env::temp_dir().join("install-a");
        let b = std::env::temp_dir().join("install-b");
        let direct = |path: &Path| Ok(path.to_path_buf());
        assert_eq!(
            require_owner("publisher", Some("publisher"), &a, &a, direct),
            Ok(())
        );
        let foreign = require_owner("publisher", Some("publisher"), &a, &b, direct)
            .expect_err("A different install owns the registration");
        assert!(foreign.contains("another install directory"));
        assert!(classic_menu(Err(foreign), || panic!("Foreign COM class was queried")).is_err());
        assert!(require_owner("other", Some("publisher"), &a, &a, direct).is_err());
        assert!(require_owner("publisher", None, &a, &a, direct).is_err());
        assert!(
            require_owner("publisher", Some("publisher"), &a, &a, |_| Err(
                std::io::Error::new(std::io::ErrorKind::TimedOut, "timeout")
            ))
            .is_err()
        );
    }

    #[test]
    fn foreign_or_unknown_registration_and_com_timeout_never_enable_classic() {
        for reason in [
            "other root",
            "PackageManager timeout",
            "manifest unreadable",
        ] {
            assert_eq!(
                classic_menu(Err(reason.into()), || panic!("COM was queried")),
                Err(reason.into())
            );
            assert!(
                after_modern_failure(Err(reason.into()), "unsupported".into())
                    .unwrap_err()
                    .contains(reason)
            );
        }
        assert_eq!(
            classic_menu(Ok(Some(Kind::Modern)), || Err("COM timeout".into())),
            Err("COM timeout".into())
        );
    }
}
