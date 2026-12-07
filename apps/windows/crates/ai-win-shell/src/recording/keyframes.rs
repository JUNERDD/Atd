use super::super::capture::{stage_image, texture::Pixels};

const EDGE: u32 = 640;
const FIRST_CHECKPOINT: i64 = 4_000_000;

struct Shot {
    at: i64,
    image: Pixels,
}

#[derive(Default)]
pub(super) struct Keyframes {
    first: Option<Shot>,
    previous: Option<Shot>,
    pending: Option<Shot>,
    last_encoded: Option<i64>,
    checkpoint: i64,
}

impl Keyframes {
    pub fn encoded(&mut self, at: i64, width: u32, height: u32, data: &[u8]) {
        self.last_encoded = Some(at);
        let thumbnail = || thumbnail(width, height, data).map(|image| Shot { at, image });
        if self.first.is_none() {
            self.first = thumbnail();
            self.checkpoint = at.saturating_add(FIRST_CHECKPOINT);
        } else if at >= self.checkpoint {
            self.previous = self.pending.take();
            self.pending = thumbnail();
            let first = self.first.as_ref().map_or(0, |shot| shot.at);
            self.checkpoint = first.saturating_add(at.saturating_sub(first).saturating_mul(2));
        }
    }

    pub fn stage(
        mut self,
        width: u32,
        height: u32,
        last_frame: Option<Vec<u8>>,
        live: impl Fn() -> bool,
    ) -> Vec<tempfile::TempPath> {
        let (Some(first), Some(last)) = (self.first.take(), self.last_encoded) else {
            return Vec::new();
        };
        let center = first.at + (last - first.at) / 2;
        let middle = [self.previous.take(), self.pending.take()]
            .into_iter()
            .flatten()
            .filter(|shot| shot.at > first.at && shot.at < last)
            .min_by_key(|shot| shot.at.abs_diff(center));
        let tail = last_frame
            .filter(|_| last != first.at)
            .and_then(|frame| thumbnail(width, height, &frame));
        let images = [Some(first.image), middle.map(|shot| shot.image), tail];
        let mut staged = Vec::new();
        for image in images.into_iter().flatten() {
            if !live() {
                return Vec::new();
            }
            match stage_image(image) {
                Ok(path) => staged.push(path),
                Err(_) => return Vec::new(),
            }
        }
        if live() { staged } else { Vec::new() }
    }
}

fn thumbnail(width: u32, height: u32, data: &[u8]) -> Option<Pixels> {
    let largest = width.max(height);
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) * 4 != data.len() as u64 {
        return None;
    }
    let scale = |side| {
        ((u64::from(side) * u64::from(largest.min(EDGE))) / u64::from(largest)).max(1) as u32
    };
    let (target_width, target_height) = (scale(width), scale(height));
    let mut bgra = Vec::with_capacity((target_width * target_height * 4) as usize);
    for row in 0..target_height {
        let y = u64::from(row) * u64::from(height) / u64::from(target_height);
        for column in 0..target_width {
            let x = u64::from(column) * u64::from(width) / u64::from(target_width);
            let at = ((y * u64::from(width) + x) * 4) as usize;
            bgra.extend_from_slice(&data[at..at + 3]);
            bgra.push(255);
        }
    }
    Some(Pixels {
        width: target_width,
        height: target_height,
        bgra,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn representative_pixels_are_opaque_and_fit_the_visual_only_limit() {
        let source = vec![42; 1280 * 800 * 4];
        let image = thumbnail(1280, 800, &source).unwrap();
        assert_eq!((image.width, image.height), (640, 400));
        assert_eq!(&image.bgra[..4], &[42, 42, 42, 255]);
        assert!(thumbnail(1280, 800, &source[..4]).is_none());
    }
}
