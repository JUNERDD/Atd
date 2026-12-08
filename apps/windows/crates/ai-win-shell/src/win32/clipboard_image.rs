pub const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_DIB_DIMENSION: usize = 8192;
pub const MAX_DIB_PIXELS: usize = 16_777_216;
pub const MAX_DIB_BYTES: usize = MAX_DIB_PIXELS * 4 + 4096;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BitmapError {
    TooLarge,
    Malformed,
}

/// A packed DIB is a BMP without its 14 byte file header. Validate the layout before building it.
pub fn decode_bitmap_file(dib: Vec<u8>) -> Result<Vec<u8>, BitmapError> {
    let header = u32::from_le_bytes(slice4(&dib, 0)?) as usize;
    if !matches!(header, 40 | 52 | 56 | 108 | 124) || header > dib.len() {
        return Err(BitmapError::Malformed);
    }
    let raw_width = i32::from_le_bytes(slice4(&dib, 4)?);
    let raw_height = i32::from_le_bytes(slice4(&dib, 8)?);
    if raw_width <= 0 || raw_height == 0 {
        return Err(BitmapError::Malformed);
    }
    let width = raw_width as usize;
    let height = raw_height.unsigned_abs() as usize;
    if width > MAX_DIB_DIMENSION
        || height > MAX_DIB_DIMENSION
        || width
            .checked_mul(height)
            .is_none_or(|pixels| pixels > MAX_DIB_PIXELS)
    {
        return Err(BitmapError::TooLarge);
    }
    let depth = u16::from_le_bytes(slice2(&dib, 14)?);
    if !matches!(depth, 1 | 4 | 8 | 16 | 24 | 32) {
        return Err(BitmapError::Malformed);
    }
    let compression = u32::from_le_bytes(slice4(&dib, 16)?);
    if !matches!(compression, 0 | 3 | 6) {
        return Err(BitmapError::Malformed);
    }
    let colors = u32::from_le_bytes(slice4(&dib, 32)?) as usize;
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
        .checked_add(masks)
        .and_then(|offset| offset.checked_add(palette.checked_mul(4)?))
        .ok_or(BitmapError::Malformed)?;
    let stride = (width * usize::from(depth)).div_ceil(32) * 4;
    let required = stride
        .checked_mul(height)
        .and_then(|bytes| pixels.checked_add(bytes))
        .ok_or(BitmapError::Malformed)?;
    if required > dib.len() {
        return Err(BitmapError::Malformed);
    }
    let total_len = dib.len().checked_add(14).ok_or(BitmapError::TooLarge)?;
    if total_len > MAX_DIB_BYTES {
        return Err(BitmapError::TooLarge);
    }
    let mut bmp = Vec::with_capacity(total_len);
    bmp.extend_from_slice(b"BM");
    bmp.extend_from_slice(&(total_len as u32).to_le_bytes());
    bmp.extend_from_slice(&[0; 4]);
    bmp.extend_from_slice(&((14 + pixels) as u32).to_le_bytes());
    bmp.extend_from_slice(&dib);
    Ok(bmp)
}

fn slice2(bytes: &[u8], start: usize) -> Result<[u8; 2], BitmapError> {
    bytes
        .get(start..start + 2)
        .and_then(|slice| slice.try_into().ok())
        .ok_or(BitmapError::Malformed)
}

fn slice4(bytes: &[u8], start: usize) -> Result<[u8; 4], BitmapError> {
    bytes
        .get(start..start + 4)
        .and_then(|slice| slice.try_into().ok())
        .ok_or(BitmapError::Malformed)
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

    fn dib32(width: i32, height: i32) -> Vec<u8> {
        let pixels = (width as usize) * (height.unsigned_abs() as usize) * 4;
        let mut bytes = vec![0; 40 + pixels];
        bytes[..4].copy_from_slice(&40u32.to_le_bytes());
        bytes[4..8].copy_from_slice(&width.to_le_bytes());
        bytes[8..12].copy_from_slice(&height.to_le_bytes());
        bytes[12..14].copy_from_slice(&1u16.to_le_bytes());
        bytes[14..16].copy_from_slice(&32u16.to_le_bytes());
        bytes
    }

    #[test]
    fn wraps_padded_dib_rows_without_moving_the_pixels() {
        let bitmap = decode_bitmap_file(dib24()).expect("valid 1x1 DIB");
        assert_eq!(&bitmap[..2], b"BM");
        assert_eq!(u32::from_le_bytes(bitmap[10..14].try_into().unwrap()), 54);
        assert_eq!(&bitmap[54..], &[0x20, 0x30, 0x40, 0]);
    }

    #[test]
    fn accepts_1440p_and_4k_32bit_dib_buffers() {
        for (width, height) in [(2560, 1440), (3840, 2160), (3840, -2160)] {
            let dib = dib32(width, height);
            assert!(
                dib.len() > MAX_IMAGE_BYTES,
                "uncompressed {width}x{height} DIB must exceed the 8 MiB compressed PNG limit"
            );
            let expected_len = 14 + dib.len();
            let bitmap = decode_bitmap_file(dib).expect("1440p/4K DIB should be accepted");
            assert_eq!(&bitmap[..2], b"BM");
            assert_eq!(bitmap.len(), expected_len);
            assert_eq!(
                u32::from_le_bytes(bitmap[2..6].try_into().unwrap()) as usize,
                expected_len
            );
            assert_eq!(u32::from_le_bytes(bitmap[10..14].try_into().unwrap()), 54);
        }
    }

    #[test]
    fn rejects_truncated_and_oversized_bitmaps_before_calling_wic() {
        let mut truncated = dib24();
        truncated.pop();
        assert_eq!(decode_bitmap_file(truncated), Err(BitmapError::Malformed));

        let mut negative_width = dib24();
        negative_width[4..8].copy_from_slice(&(-1i32).to_le_bytes());
        assert_eq!(
            decode_bitmap_file(negative_width),
            Err(BitmapError::Malformed)
        );

        let mut oversized_dim = dib24();
        oversized_dim[4..8].copy_from_slice(&i32::MAX.to_le_bytes());
        assert_eq!(
            decode_bitmap_file(oversized_dim),
            Err(BitmapError::TooLarge)
        );

        let mut over_16mp = dib24();
        over_16mp[4..8].copy_from_slice(&4097i32.to_le_bytes());
        over_16mp[8..12].copy_from_slice(&4096i32.to_le_bytes());
        assert_eq!(decode_bitmap_file(over_16mp), Err(BitmapError::TooLarge));

        let mut padded_over_cap = vec![0; MAX_DIB_BYTES];
        padded_over_cap[..44].copy_from_slice(&dib24());
        assert_eq!(
            decode_bitmap_file(padded_over_cap),
            Err(BitmapError::TooLarge)
        );
    }
}
