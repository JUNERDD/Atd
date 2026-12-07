#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(in crate::capabilities::surfaces::capture) struct Area {
    pub source: (u32, u32),
    pub left: u32,
    pub top: u32,
    pub right: u32,
    pub bottom: u32,
}

impl Area {
    pub fn full(source: (u32, u32)) -> Self {
        Self {
            source,
            left: 0,
            top: 0,
            right: source.0,
            bottom: source.1,
        }
    }

    pub fn under(targets: &[Self], point: (u32, u32)) -> Option<Self> {
        let (x, y) = point;
        targets
            .iter()
            .filter(|a| a.left <= x && x < a.right && a.top <= y && y < a.bottom)
            .min_by_key(|a| u64::from(a.right - a.left) * u64::from(a.bottom - a.top))
            .copied()
    }

    pub fn crop(
        self,
        frame: super::super::texture::Pixels,
    ) -> Result<super::super::texture::Pixels, String> {
        if (frame.width, frame.height) != self.source
            || self.right > frame.width
            || self.bottom > frame.height
            || self.left >= self.right
            || self.top >= self.bottom
            || frame.bgra.len() as u64 != u64::from(frame.width) * u64::from(frame.height) * 4
        {
            return Err("The chosen capture area changed.".into());
        }
        if self == Self::full(self.source) {
            return Ok(frame);
        }
        let width = self.right - self.left;
        let height = self.bottom - self.top;
        let mut bgra = Vec::with_capacity(width as usize * height as usize * 4);
        for y in self.top..self.bottom {
            let offset = (y as usize * frame.width as usize + self.left as usize) * 4;
            bgra.extend_from_slice(&frame.bgra[offset..offset + width as usize * 4]);
        }
        Ok(super::super::texture::Pixels {
            width,
            height,
            bgra,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::{super::super::texture::Pixels, Area};
    #[test]
    fn control_highlight_and_click_choose_the_same_smallest_half_open_rect() {
        let outer = Area::full((100, 80));
        let inner = Area {
            left: 12,
            top: 15,
            right: 18,
            bottom: 20,
            ..outer
        };
        let bounds = [outer, inner];
        assert_eq!(Area::under(&bounds, (12, 15)), Some(inner));
        assert_eq!(Area::under(&bounds, (18, 19)), Some(outer));
        assert_eq!(Area::under(&bounds, (99, 79)), Some(outer));
        assert_eq!(Area::under(&bounds, (100, 50)), None);
    }

    #[test]
    fn strides_follow_only_the_bounds_of_the_original_source() {
        let frame = || Pixels {
            width: 3,
            height: 2,
            bgra: (0..24).collect(),
        };
        let mut area = Area {
            source: (3, 2),
            left: 1,
            top: 0,
            right: 2,
            bottom: 2,
        };
        assert_eq!(
            area.crop(frame()).unwrap().bgra,
            [4, 5, 6, 7, 16, 17, 18, 19]
        );
        area.source = (2, 3);
        assert!(area.crop(frame()).is_err());
        assert_eq!(Area::full((3, 2)).crop(frame()).unwrap().bgra, frame().bgra);
    }
}
