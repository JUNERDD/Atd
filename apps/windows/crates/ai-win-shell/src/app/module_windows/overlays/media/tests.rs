use super::*;
use std::io::Write;

#[test]
fn retains_only_the_regular_encoded_local_file() {
    let mut png = tempfile::NamedTempFile::new().unwrap();
    png.write_all(b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR\x00\x00\x00\x20\x00\x00\x00\x20")
        .unwrap();
    let original = png.into_temp_path();
    assert!(Media::link(&original, Kind::Mp4).is_err());
    let retained = Media::link(&original, Kind::Png).unwrap();
    drop(original);
    assert_eq!(retained.0.bytes, 24);
    assert!(retained.0._directory.path().join("capture").is_file());
}
