use std::io::ErrorKind;

#[derive(Debug, PartialEq)]
pub(super) enum Failure {
    Unavailable(String),
    Rejected(String),
}
impl From<String> for Failure {
    fn from(s: String) -> Self {
        Self::Rejected(s)
    }
}
impl From<&str> for Failure {
    fn from(s: &str) -> Self {
        Self::Rejected(s.into())
    }
}
impl From<Failure> for String {
    fn from(error: Failure) -> Self {
        match error {
            Failure::Unavailable(s) | Failure::Rejected(s) => s,
        }
    }
}
pub(super) fn unavailable_status(status: u16) -> bool {
    matches!(status, 404 | 408 | 410 | 429 | 500..=599)
}
pub(super) fn interrupted_transport(kind: ErrorKind) -> bool {
    matches!(
        kind,
        ErrorKind::ConnectionRefused
            | ErrorKind::ConnectionReset
            | ErrorKind::ConnectionAborted
            | ErrorKind::TimedOut
            | ErrorKind::NotConnected
    )
}
/// A missing remote *base* catalog may fall back to the separately authorized target full.
pub(super) fn authenticated_base<T>(
    evidence: Result<(), Failure>,
    verify: impl FnOnce() -> Result<T, String>,
) -> Result<T, Failure> {
    evidence?;
    verify().map_err(Failure::Rejected)
}
/// A verified patch can be unavailable or inapplicable. An alternative representation
/// is accepted only after the caller independently verifies the catalog, version and PE group.
pub(super) fn rebuilt(attempt: Result<(), Failure>) -> Result<bool, String> {
    match attempt {
        Ok(()) => Ok(true),
        Err(Failure::Unavailable(_)) => Ok(false),
        Err(Failure::Rejected(e)) => Err(e),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn missing_base_catalog_allows_full_but_received_invalid_base_evidence_is_terminal() {
        let missing = authenticated_base(
            Err(Failure::Unavailable(
                "HTTP 404 fetching base catalog".into(),
            )),
            || panic!("must not parse missing evidence"),
        );
        assert_eq!(rebuilt(missing), Ok(false));
        let invalid =
            authenticated_base(Ok(()), || Err("Base catalog rejected the signer.".into()));
        assert_eq!(
            rebuilt(invalid),
            Err("Base catalog rejected the signer.".into())
        );
        let cancelled = authenticated_base(Err("Update cancelled.".into()), || {
            panic!("must not continue after cancellation")
        });
        assert_eq!(rebuilt(cancelled), Err("Update cancelled.".into()));
    }
    #[test]
    fn only_transport_unavailability_or_inapplicable_patch_allows_full() {
        assert!(unavailable_status(404));
        assert!(interrupted_transport(ErrorKind::TimedOut));
        assert!(!unavailable_status(302));
        assert!(!interrupted_transport(ErrorKind::InvalidData));
        for rejected in [
            "cancelled",
            "size",
            "digest",
            "signer",
            "member",
            "canonical",
        ] {
            assert_eq!(rebuilt(Err(rejected.into())), Err(rejected.to_owned()));
        }
        assert_eq!(
            rebuilt(Err(Failure::Unavailable(
                "verified SDK could not patch".into()
            ))),
            Ok(false)
        );
        assert_eq!(rebuilt(Ok(())), Ok(true));
    }
}
