use super::{
    render,
    review::{Review, ScrollReview},
    text,
};
use crate::capabilities::surfaces::capture::texture::Pixels;
use std::rc::Rc;

const MAX_PIXELS: u64 = 32_000_000;
const MAX_EDITS: usize = 256;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(super) struct Point {
    pub x: i32,
    pub y: i32,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Region {
    pub low: Point,
    pub high: Point,
}

impl Region {
    pub fn new(a: Point, b: Point) -> Self {
        Self {
            low: Point {
                x: a.x.min(b.x),
                y: a.y.min(b.y),
            },
            high: Point {
                x: a.x.max(b.x),
                y: a.y.max(b.y),
            },
        }
    }

    pub fn width(self) -> i32 {
        self.high.x - self.low.x
    }
    pub fn height(self) -> i32 {
        self.high.y - self.low.y
    }

    pub fn within(self, bounds: Self) -> Self {
        let clamp = |p: Point| Point {
            x: p.x.clamp(bounds.low.x, bounds.high.x),
            y: p.y.clamp(bounds.low.y, bounds.high.y),
        };
        Self {
            low: clamp(self.low),
            high: clamp(self.high),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Tool {
    Crop,
    Rectangle,
    Ellipse,
    Arrow,
    Line,
    Pen,
    Highlight,
    Text,
    Mosaic,
    Spotlight,
    Number,
}

pub(super) type Color = [u8; 3];

#[derive(Clone, Copy)]
pub(super) struct Style {
    pub color: Color,
    pub width: i32,
    pub font: text::Font,
    pub text_size: i32,
}

impl Default for Style {
    fn default() -> Self {
        Self {
            color: [66, 62, 242],
            width: 4,
            font: text::Font::Ui,
            text_size: 28,
        }
    }
}

#[derive(Clone)]
pub(super) enum Mark {
    Crop(Region),
    Batch(Vec<Mark>),
    Rectangle(Region, Style),
    Ellipse(Region, Style),
    Arrow(Point, Point, Style),
    Line(Point, Point, Style),
    Pen(Vec<Point>, Style, bool),
    Mosaic(Region, i32),
    SensitiveMosaic(Vec<Region>),
    Spotlight(Region),
    Text(Point, String, Style),
    Replace(Region, String, Style),
    Tint(Region),
    Number(Point, usize, Style),
}

#[derive(Clone)]
pub(super) struct History {
    pixels: Rc<Pixels>,
    marks: Vec<Mark>,
    next: usize,
    pub review: Review,
}

#[derive(Clone)]
pub(in crate::capabilities::surfaces::capture) struct HistorySnapshot(History);

impl HistorySnapshot {
    pub fn retained_pixels(&self) -> usize {
        self.0.pixels.bgra.len() / 4
    }

    pub(super) fn open(self) -> History {
        self.0
    }
}

impl History {
    pub fn new(pixels: Pixels) -> Result<Self, String> {
        let area = u64::from(pixels.width) * u64::from(pixels.height);
        if area == 0 || area > MAX_PIXELS || area * 4 != pixels.bgra.len() as u64 {
            return Err("The screenshot dimensions are invalid.".into());
        }
        Ok(Self {
            pixels: Rc::new(pixels),
            marks: Vec::new(),
            next: 0,
            review: Review::default(),
        })
    }

    pub fn bounds(&self) -> Region {
        Region {
            low: Point::default(),
            high: Point {
                x: self.pixels.width as i32,
                y: self.pixels.height as i32,
            },
        }
    }

    pub fn crop(&self) -> Region {
        self.marks[..self.next]
            .iter()
            .rev()
            .find_map(|mark| match mark {
                Mark::Crop(region) => Some(*region),
                _ => None,
            })
            .unwrap_or_else(|| self.bounds())
    }

    pub fn push(&mut self, mark: Mark) -> bool {
        if self.next >= MAX_EDITS {
            return false;
        }
        self.marks.truncate(self.next);
        self.marks.push(mark);
        self.next += 1;
        self.review.change();
        true
    }

    pub fn can_undo(&self) -> bool {
        self.next > 0
    }
    pub fn can_redo(&self) -> bool {
        self.next < self.marks.len()
    }
    pub fn undo(&mut self) {
        if self.can_undo() {
            self.next -= 1;
            self.review.change();
        }
    }
    pub fn redo(&mut self) {
        if self.can_redo() {
            self.next += 1;
            self.review.change();
        }
    }

    pub fn next_number(&self) -> usize {
        self.marks[..self.next]
            .iter()
            .map(count_steps)
            .sum::<usize>()
            + 1
    }

    pub fn scroll_review(&self) -> Option<ScrollReview> {
        fn conceals_source(mark: &Mark) -> bool {
            match mark {
                Mark::Mosaic(..) | Mark::SensitiveMosaic(_) | Mark::Replace(..) => true,
                Mark::Batch(marks) => marks.iter().any(conceals_source),
                _ => false,
            }
        }
        if self.crop() != self.bounds() || self.marks[..self.next].iter().any(conceals_source) {
            return None;
        }
        self.review.scroll_review()
    }

    pub fn from_scroll(pixels: Pixels, policy: ScrollReview) -> Result<Self, String> {
        Ok(Self {
            review: policy.new_review(),
            ..Self::new(pixels)?
        })
    }

    pub fn can_export(&self) -> bool {
        self.review.can_export()
    }

    pub fn render(&self, largest: i32, draft: Option<&Mark>) -> Result<Pixels, String> {
        render::render(
            &self.pixels,
            self.crop(),
            &self.marks[..self.next],
            largest,
            draft,
        )
    }

    pub fn flatten_sensitive(&mut self, regions: Vec<Region>) -> Result<(), String> {
        let composed = self.render(i32::MAX, Some(&Mark::SensitiveMosaic(regions)))?;
        let mut flattened = Self::new(composed)?;
        flattened.review = self.review.clone();
        flattened.review.burned();
        *self = flattened;
        Ok(())
    }

    pub fn snapshot(&self) -> HistorySnapshot {
        HistorySnapshot(Self {
            pixels: self.pixels.clone(),
            marks: self.marks[..self.next].to_vec(),
            next: self.next,
            review: self.review.clone(),
        })
    }
}

fn count_steps(mark: &Mark) -> usize {
    match mark {
        Mark::Number(..) => 1,
        Mark::Batch(marks) => marks.iter().map(count_steps).sum(),
        _ => 0,
    }
}

#[cfg(test)]
#[path = "history_tests.rs"]
mod tests;
