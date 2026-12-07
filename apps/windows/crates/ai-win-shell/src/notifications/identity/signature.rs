use ai_win_platform::authenticode::{decode_sha256_pin, verify_file_leaf_pin};
use std::{fs::File, path::Path};

pub(super) fn pin(encoded: &str) -> Option<[u8; 32]> {
    decode_sha256_pin(encoded)
}

pub(super) fn matches(path: &Path, expected: &[u8; 32]) -> bool {
    File::open(path).is_ok_and(|image| verify_file_leaf_pin(&image, path, expected))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_accepts_a_complete_build_certificate_pin() {
        assert_eq!(pin(&"ab".repeat(32)), Some([0xab; 32]));
        for wrong in [
            "".to_owned(),
            "ab".repeat(31),
            "AB".repeat(32),
            "à".repeat(32),
        ] {
            assert!(pin(&wrong).is_none());
        }
    }
}
