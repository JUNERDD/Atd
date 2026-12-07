//! Windows process identity (`HeldProcess`, `GetProcessTimes`, `TokenUser` SID, `CompareStringOrdinal`,
//! `SHGetKnownFolderPath`) and Atd build verification.

#[cfg(windows)]
pub mod dev_receipt;

/// Returns `true` when `parent` is a valid non-zero FILETIME tick count no newer than `child`.
pub const fn valid_parent_time(parent: u64, child: u64) -> bool {
    parent != 0 && parent <= child
}

#[cfg(windows)]
mod atd;
#[cfg(windows)]
mod win;
#[cfg(windows)]
pub use atd::*;
#[cfg(windows)]
pub use win::*;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parent_creation_time_must_be_nonzero_and_not_after_child() {
        assert!(valid_parent_time(100, 100));
        assert!(valid_parent_time(99, 100));
        assert!(!valid_parent_time(101, 100));
        assert!(!valid_parent_time(0, 100));
    }
}
