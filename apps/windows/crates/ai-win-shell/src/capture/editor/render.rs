use super::{
    history::{Mark, Point, Region, Style},
    raster, sensitive, text,
};
use crate::capabilities::surfaces::capture::texture::Pixels;

pub(super) fn render(
    source: &Pixels,
    crop: Region,
    marks: &[Mark],
    largest: i32,
    draft: Option<&Mark>,
) -> Result<Pixels, String> {
    let transform = Transform::new(crop, largest);
    let mut pixels = resize(source, &transform);
    let sensitive = |mark: &&Mark| matches!(mark, Mark::SensitiveMosaic(_));
    for mark in marks.iter().chain(draft).filter(sensitive) {
        transform.render(&mut pixels, mark)?;
    }
    for mark in marks.iter().chain(draft) {
        transform.render(&mut pixels, mark)?;
    }
    Ok(pixels)
}

struct Transform {
    crop: Region,
    numerator: i32,
    denominator: i32,
}

impl Transform {
    fn new(crop: Region, largest: i32) -> Self {
        let denominator = crop.width().max(crop.height());
        let numerator = denominator.min(largest);
        Self {
            crop,
            numerator,
            denominator,
        }
    }

    fn scale(&self, length: i32) -> i32 {
        (i64::from(length) * i64::from(self.numerator) / i64::from(self.denominator)) as i32
    }

    fn point(&self, p: Point) -> Point {
        Point {
            x: self.scale(p.x - self.crop.low.x),
            y: self.scale(p.y - self.crop.low.y),
        }
    }

    fn region(&self, region: Region) -> Region {
        Region::new(self.point(region.low), self.point(region.high))
    }

    fn style(&self, style: Style) -> Style {
        Style {
            width: self.scale(style.width).max(1),
            text_size: self.scale(style.text_size).max(4),
            ..style
        }
    }

    fn render(&self, pixels: &mut Pixels, mark: &Mark) -> Result<(), String> {
        match mark {
            Mark::Crop(_) => {}
            Mark::Batch(marks) => {
                for mark in marks {
                    self.render(pixels, mark)?;
                }
            }
            Mark::Rectangle(r, s) => raster::rectangle(pixels, self.region(*r), self.style(*s)),
            Mark::Ellipse(r, s) => raster::ellipse(pixels, self.region(*r), self.style(*s)),
            Mark::Arrow(a, b, s) => {
                raster::arrow(pixels, self.point(*a), self.point(*b), self.style(*s))
            }
            Mark::Line(a, b, s) => raster::line(
                pixels,
                self.point(*a),
                self.point(*b),
                self.style(*s),
                false,
            ),
            Mark::Pen(points, s, highlight) => {
                let style = self.style(*s);
                for pair in points.windows(2) {
                    raster::line(
                        pixels,
                        self.point(pair[0]),
                        self.point(pair[1]),
                        style,
                        *highlight,
                    );
                }
            }
            Mark::Mosaic(r, block) => {
                raster::mosaic(pixels, self.region(*r), self.scale(*block).max(2))
            }
            Mark::SensitiveMosaic(regions) => {
                for region in regions {
                    let covered =
                        sensitive::scale(*region, self.crop, self.numerator, self.denominator);
                    raster::private_mosaic(pixels, covered);
                }
            }
            Mark::Spotlight(r) => raster::spotlight(pixels, self.region(*r)),
            Mark::Text(point, value, style) => {
                text::draw(pixels, self.point(*point), value, self.style(*style))?
            }
            Mark::Replace(region, value, style) => {
                let region = self.region(*region);
                raster::fill_region(pixels, region, [245; 3], false);
                text::draw_in(pixels, region, value, self.style(*style))?;
            }
            Mark::Tint(region) => {
                raster::fill_region(pixels, self.region(*region), [55, 218, 245], true)
            }
            Mark::Number(point, number, style) => {
                let point = self.point(*point);
                let style = self.style(*style);
                raster::badge(pixels, point, style);
                text::draw(
                    pixels,
                    point,
                    &number.to_string(),
                    Style {
                        color: [255; 3],
                        ..style
                    },
                )?;
            }
        }
        Ok(())
    }
}

fn resize(source: &Pixels, transform: &Transform) -> Pixels {
    let width = transform.scale(transform.crop.width()).max(1) as u32;
    let height = transform.scale(transform.crop.height()).max(1) as u32;
    let mut bgra = Vec::with_capacity(width as usize * height as usize * 4);
    let left = transform.crop.low.x as usize;
    let top = transform.crop.low.y as usize;
    let old_width = transform.crop.width() as usize;
    let old_height = transform.crop.height() as usize;
    for y in 0..height as usize {
        let row = (top + y * old_height / height as usize) * source.width as usize;
        if old_width == width as usize {
            let at = (row + left) * 4;
            bgra.extend_from_slice(&source.bgra[at..at + old_width * 4]);
        } else {
            for x in 0..width as usize {
                let at = (row + left + x * old_width / width as usize) * 4;
                bgra.extend_from_slice(&source.bgra[at..at + 4]);
            }
        }
    }
    Pixels {
        width,
        height,
        bgra,
    }
}
