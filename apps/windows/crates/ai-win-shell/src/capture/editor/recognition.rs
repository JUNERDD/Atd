use super::history::{Point, Region};
use crate::capabilities::surfaces::capture::ocr::Word;
use std::ops::Range;

const MAX_BOXES: usize = 8_000;
const MAX_TEXT_UNITS: usize = 512;

#[derive(Clone, Copy, Debug)]
pub(super) struct Bounds {
    pub left: f32,
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
}

impl Bounds {
    fn from_word(word: &Word, crop: Region) -> Option<Self> {
        let values = [word.x, word.y, word.x + word.width, word.y + word.height];
        if !values.iter().all(|n| n.is_finite()) {
            return None;
        }
        let [left, top, right, bottom] = values;
        let width = crop.width() as f32;
        let height = crop.height() as f32;
        let bounds = Self {
            left: left.clamp(0.0, width),
            top: top.clamp(0.0, height),
            right: right.clamp(0.0, width),
            bottom: bottom.clamp(0.0, height),
        };
        (bounds.left < bounds.right && bounds.top < bounds.bottom).then_some(bounds)
    }

    fn intersection(self, other: Self) -> bool {
        self.left < other.right
            && self.right > other.left
            && self.top < other.bottom
            && self.bottom > other.top
    }

    fn contains(self, x: f32, y: f32) -> bool {
        self.left <= x && x < self.right && self.top <= y && y < self.bottom
    }

    pub fn region(self, crop: Region, inset: i32) -> Region {
        Region::new(
            Point {
                x: crop.low.x + self.left.floor() as i32 - inset,
                y: crop.low.y + self.top.floor() as i32 - inset,
            },
            Point {
                x: crop.low.x + self.right.ceil() as i32 + inset,
                y: crop.low.y + self.bottom.ceil() as i32 + inset,
            },
        )
        .within(crop)
    }
}

pub(super) struct Token {
    pub text: String,
    pub bounds: Bounds,
}

struct Glyph {
    word: usize,
    bytes: Range<usize>,
    bounds: Bounds,
}

#[derive(Default)]
pub(super) struct Recognition {
    pub words: Vec<Token>,
    glyphs: Vec<Glyph>,
    pub truncated: bool,
}

impl Recognition {
    pub fn new(words: Vec<Word>, crop: Region) -> Self {
        let mut scan = Self::default();
        let mut read = 0;
        for word in words {
            read += word.text.chars().take(MAX_BOXES + 1).count();
            if read > MAX_BOXES {
                scan.truncated = true;
                break;
            }
            let Some(bounds) = Bounds::from_word(&word, crop) else {
                scan.truncated = true;
                continue;
            };
            if word.text.is_empty() {
                continue;
            }
            let word_index = scan.words.len();
            let ranges = graphemes(&word.text);
            let count = ranges.len() as f32;
            let width = (bounds.right - bounds.left) / count;
            scan.glyphs
                .extend(ranges.into_iter().enumerate().map(|(i, bytes)| Glyph {
                    word: word_index,
                    bytes,
                    bounds: Bounds {
                        left: bounds.left + width * i as f32,
                        right: bounds.left + width * (i + 1) as f32,
                        ..bounds
                    },
                }));
            scan.words.push(Token {
                text: word.text,
                bounds,
            });
        }
        scan
    }

    pub fn pick(&self, point: Point, crop: Region) -> Option<(Region, String)> {
        let x = (point.x - crop.low.x) as f32 + 0.5;
        let y = (point.y - crop.low.y) as f32 + 0.5;
        let hit = self
            .glyphs
            .iter()
            .find(|glyph| glyph.bounds.contains(x, y))?;
        Some((hit.bounds.region(crop, 0), self.join(std::iter::once(hit))))
    }

    pub fn select(&self, region: Region, crop: Region) -> String {
        let mut region = region.within(crop);
        region.high.x = region.high.x.max(region.low.x + 1);
        region.high.y = region.high.y.max(region.low.y + 1);
        let target = Bounds {
            left: (region.low.x - crop.low.x) as f32,
            top: (region.low.y - crop.low.y) as f32,
            right: (region.high.x - crop.low.x) as f32,
            bottom: (region.high.y - crop.low.y) as f32,
        };
        self.join(
            self.glyphs
                .iter()
                .filter(|glyph| target.intersection(glyph.bounds)),
        )
    }

    fn join<'a>(&self, glyphs: impl Iterator<Item = &'a Glyph>) -> String {
        let mut output = String::new();
        let mut previous = None;
        let mut units = 0;
        for glyph in glyphs {
            let split = previous.is_some_and(|pair| pair != (glyph.word, glyph.bytes.start));
            let text = &self.words[glyph.word].text[glyph.bytes.clone()];
            let needed = text.encode_utf16().count() + usize::from(split);
            if units + needed > MAX_TEXT_UNITS {
                break;
            }
            if split {
                output.push(' ');
            }
            output.push_str(text);
            units += needed;
            previous = Some((glyph.word, glyph.bytes.end));
        }
        output
    }
}

fn graphemes(text: &str) -> Vec<Range<usize>> {
    let latin =
        |c: char| c.is_ascii() || matches!(c, '\u{00c0}'..='\u{024f}' | '\u{1e00}'..='\u{1eff}');
    let combining = |c: char| matches!(c, '\u{0300}'..='\u{036f}');
    if !text.chars().all(|c| latin(c) || combining(c)) {
        return std::iter::once(0..text.len()).collect();
    }
    let mut offsets = text
        .char_indices()
        .filter_map(|(start, c)| (start == 0 || !combining(c)).then_some(start))
        .peekable();
    let mut output = Vec::new();
    while let Some(start) = offsets.next() {
        output.push(start..offsets.peek().copied().unwrap_or(text.len()));
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: i32, y: i32, width: i32, height: i32) -> Region {
        Region::new(
            Point { x, y },
            Point {
                x: x + width,
                y: y + height,
            },
        )
    }

    fn word(text: &str, x: f32, width: f32) -> Word {
        Word {
            text: text.into(),
            x,
            y: 15.0,
            width,
            height: 10.0,
        }
    }

    #[test]
    fn selects_exact_latin_characters_and_preserves_non_latin_word_boundaries() {
        let crop = rect(100, 200, 150, 50);
        let scan = Recognition::new(
            vec![word("ABCD", 10.0, 40.0), word("您好", 60.0, 25.0)],
            crop,
        );
        assert_eq!(scan.select(rect(120, 216, 20, 8), crop), "BC");
        assert_eq!(scan.pick(Point { x: 120, y: 219 }, crop).unwrap().1, "B");
        assert_eq!(scan.pick(Point { x: 176, y: 219 }, crop).unwrap().1, "您好");
        assert_eq!(scan.select(rect(139, 216, 27, 8), crop), "CD 您好");
    }

    #[test]
    fn does_not_split_combining_characters_and_bounds_selection_output() {
        let crop = rect(0, 0, 9000, 100);
        let scan = Recognition::new(vec![word("Cafe\u{0301}", 0.0, 40.0)], crop);
        assert_eq!(scan.select(rect(30, 15, 10, 10), crop), "e\u{0301}");
        let scan = Recognition::new(
            vec![
                word(&"x".repeat(8000), 0.0, 8000.0),
                word("extra", 0.0, 40.0),
            ],
            crop,
        );
        assert_eq!(scan.glyphs.len(), MAX_BOXES);
        assert!(scan.truncated);
        assert_eq!(scan.select(crop, crop).len(), MAX_TEXT_UNITS);
    }
}
