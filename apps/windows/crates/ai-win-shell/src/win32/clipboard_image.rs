pub const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;

/// A packed DIB is a BMP without its 14 byte file header. Validate the layout before building it.
pub fn bitmap_file(dib: Vec<u8>) -> Option<Vec<u8>> {
    let header = u32::from_le_bytes(dib.get(0..4)?.try_into().ok()?) as usize;
    if !matches!(header, 40 | 52 | 56 | 108 | 124) || header > dib.len() {
        return None;
    }
    let width = i32::from_le_bytes(dib.get(4..8)?.try_into().ok()?) as usize;
    let height = i32::from_le_bytes(dib.get(8..12)?.try_into().ok()?).unsigned_abs() as usize;
    if !(1..=8192).contains(&width) || !(1..=8192).contains(&height) || width * height > 16_777_216
    {
        return None;
    }
    let depth = u16::from_le_bytes(dib.get(14..16)?.try_into().ok()?);
    if !matches!(depth, 1 | 4 | 8 | 16 | 24 | 32) {
        return None;
    }
    let compression = u32::from_le_bytes(dib.get(16..20)?.try_into().ok()?);
    if !matches!(compression, 0 | 3 | 6) {
        return None;
    }
    let colors = u32::from_le_bytes(dib.get(32..36)?.try_into().ok()?) as usize;
    let palette = if colors == 0 && depth <= 8 {
        1usize << depth
    } else {
        colors
    };
    let masks = if header == 40 {
        match compression {
            3 => 12,
            6 => 16,
            _ => 0,
        }
    } else {
        0
    };
    let pixels = header
        .checked_add(masks)?
        .checked_add(palette.checked_mul(4)?)?;
    let stride = (width * usize::from(depth)).div_ceil(32) * 4;
    if pixels.checked_add(stride * height)? > dib.len() || dib.len() + 14 > MAX_IMAGE_BYTES {
        return None;
    }
    let mut bmp = Vec::with_capacity(14 + dib.len());
    bmp.extend_from_slice(b"BM");
    bmp.extend_from_slice(&((14 + dib.len()) as u32).to_le_bytes());
    bmp.extend_from_slice(&[0; 4]);
    bmp.extend_from_slice(&((14 + pixels) as u32).to_le_bytes());
    bmp.extend_from_slice(&dib);
    Some(bmp)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dib24() -> Vec<u8> {
        let mut bytes = vec![0; 44];
        bytes[..4].copy_from_slice(&40u32.to_le_bytes());
        bytes[4..8].copy_from_slice(&1i32.to_le_bytes());
        bytes[8..12].copy_from_slice(&1i32.to_le_bytes());
        bytes[12..14].copy_from_slice(&1u16.to_le_bytes());
        bytes[14..16].copy_from_slice(&24u16.to_le_bytes());
        bytes[40..].copy_from_slice(&[0x20, 0x30, 0x40, 0]);
        bytes
    }

    #[test]
    fn wraps_padded_dib_rows_without_moving_the_pixels() {
        let bitmap = bitmap_file(dib24()).expect("valid 1x1 DIB");
        assert_eq!(&bitmap[..2], b"BM");
        assert_eq!(u32::from_le_bytes(bitmap[10..14].try_into().unwrap()), 54);
        assert_eq!(&bitmap[54..], &[0x20, 0x30, 0x40, 0]);
    }

    #[test]
    fn rejects_truncated_and_oversized_bitmaps_before_calling_wic() {
        let mut truncated = dib24();
        truncated.pop();
        assert!(bitmap_file(truncated).is_none());
        let mut oversized = dib24();
        oversized[4..8].copy_from_slice(&i32::MAX.to_le_bytes());
        assert!(bitmap_file(oversized).is_none());
    }
}
