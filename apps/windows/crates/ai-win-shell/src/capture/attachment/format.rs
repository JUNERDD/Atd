#[derive(Debug, PartialEq, Eq)]
pub(super) enum Format {
    Png,
    Jpeg,
    Gif,
    Bmp,
    Webp,
    Tiff,
    Heif,
}

pub(super) fn identify(bytes: &[u8]) -> Option<Format> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some(Format::Png)
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some(Format::Jpeg)
    } else if bytes.starts_with(b"GIF89a") || bytes.starts_with(b"GIF87a") {
        Some(Format::Gif)
    } else if bytes.starts_with(b"BM") {
        Some(Format::Bmp)
    } else if bytes.starts_with(b"II*\0") || bytes.starts_with(b"MM\0*") {
        Some(Format::Tiff)
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some(Format::Webp)
    } else if bytes.get(4..8) == Some(b"ftyp") {
        let end = u32::from_be_bytes(bytes.get(..4)?.try_into().ok()?) as usize;
        if !(16..=4096).contains(&end) || !end.is_multiple_of(4) {
            return None;
        }
        let image_brand = |s: &[u8]| {
            matches!(
                s,
                b"avif" | b"avis" | b"heic" | b"heix" | b"hevc" | b"hevx" | b"mif1" | b"msf1"
            )
        };
        let compatible = bytes.get(16..end)?;
        (image_brand(&bytes[8..12])
            || compatible
                .as_chunks::<4>()
                .0
                .iter()
                .any(|brand| image_brand(brand)))
        .then_some(Format::Heif)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recognizes_both_tiff_orders_and_webp() {
        assert_eq!(identify(b"II*\0abcd"), Some(Format::Tiff));
        assert_eq!(identify(b"MM\0*abcd"), Some(Format::Tiff));
        assert_eq!(identify(b"RIFFsizeWEBPabcd"), Some(Format::Webp));
        assert_eq!(identify(b"RIFFsizeWAVEabcd"), None);
    }
    #[test]
    fn checks_heif_and_avif_inside_only_the_declared_ftyp() {
        assert_eq!(identify(b"\0\0\0\x10ftypheic\0\0\0\0"), Some(Format::Heif));
        assert_eq!(
            identify(b"\0\0\0\x14ftypisom\0\0\0\0avif"),
            Some(Format::Heif)
        );
        assert_eq!(identify(b"\0\0\0\x10ftypisom\0\0\0\0avif"), None);
        assert_eq!(identify(b"\0\0\0\x14ftypavif"), None);
    }
}
