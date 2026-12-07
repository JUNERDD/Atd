use super::history::{Color, Point, Region, Style};
use crate::capabilities::surfaces::capture::texture::Pixels;
use std::f64::consts::TAU;

fn bounds(pixels: &Pixels) -> Region {
    Region {
        low: Point::default(),
        high: Point {
            x: pixels.width as i32,
            y: pixels.height as i32,
        },
    }
}

fn offset(pixels: &Pixels, x: i32, y: i32) -> usize {
    (y as usize * pixels.width as usize + x as usize) * 4
}

fn dot(pixels: &mut Pixels, center: Point, radius: i32, color: Color, highlight: bool) {
    let region = Region::new(
        Point {
            x: center.x - radius,
            y: center.y - radius,
        },
        Point {
            x: center.x + radius + 1,
            y: center.y + radius + 1,
        },
    )
    .within(bounds(pixels));
    for y in region.low.y..region.high.y {
        for x in region.low.x..region.high.x {
            if (x - center.x).pow(2) + (y - center.y).pow(2) <= radius.pow(2) {
                let at = offset(pixels, x, y);
                if highlight {
                    for (channel, &value) in pixels.bgra[at..at + 3].iter_mut().zip(&color) {
                        *channel = ((u16::from(*channel) * 2 + u16::from(value)) / 3) as u8;
                    }
                } else {
                    pixels.bgra[at..at + 3].copy_from_slice(&color);
                    pixels.bgra[at + 3] = 255;
                }
            }
        }
    }
}

pub(super) fn line(pixels: &mut Pixels, a: Point, b: Point, style: Style, highlight: bool) {
    let radius = (style.width / 2).max(1);
    let Some((a, b)) = clip(pixels, a, b, radius) else {
        return;
    };
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    let steps = dx.abs().max(dy.abs()).max(1);
    // Sample at approximately one pixel for an unbroken stroke, widening with circular caps.
    let spacing = if highlight {
        (radius / 2).max(1)
    } else {
        (radius / 4).max(1)
    };
    for step in (0..steps).step_by(spacing as usize).chain([steps]) {
        let coord = |start: i32, delta: i32| {
            start + (i64::from(step) * i64::from(delta) / i64::from(steps)) as i32
        };
        dot(
            pixels,
            Point {
                x: coord(a.x, dx),
                y: coord(a.y, dy),
            },
            radius,
            style.color,
            highlight,
        );
    }
}

fn clip(pixels: &Pixels, a: Point, b: Point, pad: i32) -> Option<(Point, Point)> {
    let dx = f64::from(b.x - a.x);
    let dy = f64::from(b.y - a.y);
    let mut lo: f64 = 0.0;
    let mut hi: f64 = 1.0;
    for (slope, distance) in [
        (-dx, f64::from(a.x + pad)),
        (dx, f64::from(pixels.width as i32 + pad - a.x)),
        (-dy, f64::from(a.y + pad)),
        (dy, f64::from(pixels.height as i32 + pad - a.y)),
    ] {
        if slope == 0.0 {
            if distance < 0.0 {
                return None;
            }
        } else if slope < 0.0 {
            lo = lo.max(distance / slope);
        } else {
            hi = hi.min(distance / slope);
        }
    }
    let point = |t: f64| Point {
        x: a.x + (dx * t).round() as i32,
        y: a.y + (dy * t).round() as i32,
    };
    (lo <= hi).then(|| (point(lo), point(hi)))
}

pub(super) fn rectangle(pixels: &mut Pixels, r: Region, style: Style) {
    let p1 = Point {
        x: r.high.x,
        y: r.low.y,
    };
    let p2 = Point {
        x: r.low.x,
        y: r.high.y,
    };
    for (a, b) in [(r.low, p1), (p1, r.high), (r.high, p2), (p2, r.low)] {
        line(pixels, a, b, style, false);
    }
}

pub(super) fn ellipse(pixels: &mut Pixels, r: Region, style: Style) {
    let rx = f64::from(r.width()) / 2.0;
    let ry = f64::from(r.height()) / 2.0;
    let cx = f64::from(r.low.x) + rx;
    let cy = f64::from(r.low.y) + ry;
    let sides = ((rx.max(ry) * TAU / 4.0) as i32).clamp(12, 2_048);
    let mut prev = Point {
        x: r.high.x,
        y: cy as i32,
    };
    for i in 1..=sides {
        let angle = TAU * f64::from(i) / f64::from(sides);
        let next = Point {
            x: (cx + rx * angle.cos()) as i32,
            y: (cy + ry * angle.sin()) as i32,
        };
        line(pixels, prev, next, style, false);
        prev = next;
    }
}

pub(super) fn arrow(pixels: &mut Pixels, a: Point, b: Point, style: Style) {
    line(pixels, a, b, style, false);
    let dx = f64::from(b.x - a.x);
    let dy = f64::from(b.y - a.y);
    let length = dx.hypot(dy);
    if length < 2.0 {
        return;
    }
    let size = f64::from(style.width * 4).max(8.0).min(length * 0.6);
    let (ux, uy) = (dx / length, dy / length);
    for side in [-0.55, 0.55] {
        let head = Point {
            x: b.x + ((-ux + uy * side) * size).round() as i32,
            y: b.y + ((-uy - ux * side) * size).round() as i32,
        };
        line(pixels, b, head, style, false);
    }
}

pub(super) fn mosaic(pixels: &mut Pixels, region: Region, block: i32) {
    let r = region.within(bounds(pixels));
    for y in (r.low.y..r.high.y).step_by(block as usize) {
        for x in (r.low.x..r.high.x).step_by(block as usize) {
            let end_x = (x + block).min(r.high.x);
            let end_y = (y + block).min(r.high.y);
            let mut sum = [0u64; 3];
            for sy in y..end_y {
                for sx in x..end_x {
                    let at = offset(pixels, sx, sy);
                    for (total, &value) in sum.iter_mut().zip(&pixels.bgra[at..at + 3]) {
                        *total += u64::from(value);
                    }
                }
            }
            let count = (end_x - x) as u64 * (end_y - y) as u64;
            // Cropping may expose a partial mosaic cell. Keep very small cells opaque so
            // that a one-pixel sliver never carries the original value into the export.
            let color = if end_x - x < 3 || end_y - y < 3 {
                [0; 3]
            } else {
                sum.map(|total| (total / count) as u8)
            };
            for sy in y..end_y {
                for sx in x..end_x {
                    let at = offset(pixels, sx, sy);
                    pixels.bgra[at..at + 3].copy_from_slice(&color);
                }
            }
        }
    }
}

pub(super) fn spotlight(pixels: &mut Pixels, region: Region) {
    let w = pixels.width as usize;
    for (index, pixel) in pixels.bgra.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let (x, y) = ((index % w) as i32, (index / w) as i32);
        if x < region.low.x || x >= region.high.x || y < region.low.y || y >= region.high.y {
            for value in &mut pixel[..3] {
                *value /= 3;
            }
        }
    }
}

pub(super) fn badge(pixels: &mut Pixels, point: Point, style: Style) {
    let size = style.text_size / 2 + 5;
    dot(
        pixels,
        Point {
            x: point.x + size,
            y: point.y + size,
        },
        size,
        style.color,
        false,
    );
}

/// Uses fixed opaque tiles. Source pixels never influence the visible redaction.
pub(super) fn private_mosaic(pixels: &mut Pixels, region: Region) {
    let r = region.within(bounds(pixels));
    for y in r.low.y..r.high.y {
        for x in r.low.x..r.high.x {
            let shade = if (x / 7 + y / 7) % 2 == 0 { 34 } else { 46 };
            let at = offset(pixels, x, y);
            pixels.bgra[at..at + 4].copy_from_slice(&[shade, shade, shade, 255]);
        }
    }
}

pub(super) fn fill_region(pixels: &mut Pixels, region: Region, color: Color, translucent: bool) {
    let region = region.within(bounds(pixels));
    for y in region.low.y..region.high.y {
        for x in region.low.x..region.high.x {
            let at = offset(pixels, x, y);
            if translucent {
                for (channel, tint) in pixels.bgra[at..at + 3].iter_mut().zip(color) {
                    *channel = ((u16::from(*channel) * 2 + u16::from(tint)) / 3) as u8;
                }
            } else {
                pixels.bgra[at..at + 3].copy_from_slice(&color);
            }
            pixels.bgra[at + 3] = 255;
        }
    }
}
