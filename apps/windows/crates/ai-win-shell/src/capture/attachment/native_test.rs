use super::*;
#[test]
fn actual_system_tiff_codec_decodes_bounded_synthetic_pixel() {
    // Uncompressed 1x1, eight-bit black-is-zero TIFF. All offsets are derived from the IFD.
    let tags = [
        (256, 4, 1),
        (257, 4, 1),
        (258, 3, 8),
        (259, 3, 1),
        (262, 3, 1),
        (273, 4, 134),
        (277, 3, 1),
        (278, 4, 1),
        (279, 4, 1),
        (284, 3, 1),
    ];
    let mut input = b"II*\0\x08\0\0\0".to_vec();
    input.extend(10u16.to_le_bytes());
    for (tag, kind, value) in tags {
        input.extend((tag as u16).to_le_bytes());
        input.extend((kind as u16).to_le_bytes());
        input.extend(1u32.to_le_bytes());
        input.extend((value as u32).to_le_bytes());
    }
    input.extend(0u32.to_le_bytes());
    assert_eq!(input.len(), 134);
    input.push(128);
    // SAFETY: This test thread owns the MTA; all decoder objects drop before the apartment.
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok().unwrap();
    }
    let pixel = decode(&input);
    // SAFETY: Balance the successful initialization above on this same thread.
    unsafe {
        CoUninitialize();
    }
    let pixel = pixel.unwrap();
    assert_eq!((pixel.width, pixel.height), (1, 1));
    assert_eq!(pixel.bgra, [128, 128, 128, 255]);
}
