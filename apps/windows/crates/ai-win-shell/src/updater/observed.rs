use super::*;

/// Read the effective deployed identity without adding or repairing a registration.
pub fn confirm_target(root: &Path) -> Result<String, String> {
    let _apartment = DeploymentApartment::open()?;
    let _lock = registration_lock()?;
    let found =
        installed_at(&package_manager()?, root)?.ok_or("The target sparse package is absent.")?;
    let (_base, base) = manifest::archive(&root.join("Atd.Base.msix"), Kind::Base)?;
    if found.identity != base {
        let (_modern, modern) = manifest::archive(&root.join("Atd.Explorer.msix"), Kind::Modern)?;
        explorer_policy::require_paired_variants(&base, &modern)?;
        explorer_policy::confirm(Some(&found.identity), &modern)?;
    }
    Ok(found.identity.full_name)
}
