pub(super) fn unique_public(oid: &str) -> bool {
    let Some(suffix) = oid.strip_prefix("1.3.6.1.4.1.311.97.") else {
        return false;
    };
    let mut arcs = suffix.split('.');
    if matches!(arcs.next(), None | Some("0" | "1")) || arcs.next().is_none() {
        return false;
    }
    suffix.split('.').all(|arc| {
        !arc.is_empty()
            && (arc == "0" || !arc.starts_with('0'))
            && arc.bytes().all(|b| b.is_ascii_digit())
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn requires_approved_public_profile_outside_shared_and_private_oid_namespace() {
        assert!(unique_public(
            "1.3.6.1.4.1.311.97.990309390.766961637.194916062.941502583"
        ));
        for oid in [
            "1.3.6.1.5.5.7.3.3",
            "1.3.6.1.4.1.311.97.1.0",
            "1.3.6.1.4.1.311.97.1.4.1.22",
            "1.3.6.1.4.1.311.97.1.3.1.33",
            "1.3.6.1.4.1.311.97.25.",
            "1.3.6.1.4.1.311.97.002.2",
            "1.3.6.1.4.1.311.97.2",
            "1.3.6.1.4.1.311.97.6.E",
        ] {
            assert!(!unique_public(oid));
        }
    }
}
