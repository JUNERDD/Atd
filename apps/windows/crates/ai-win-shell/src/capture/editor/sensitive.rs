use super::{
    history::{Point, Region},
    recognition::{Bounds, Token},
};

const MAX_REGIONS: usize = 64;
const COVER_PADDING: i32 = 3;

pub(super) fn candidates(words: &[Token], crop: Region) -> Vec<Region> {
    let mut boxes = Vec::new();
    let mut run = Vec::new();
    for word in words {
        if numeric(&word.text) && run.last().is_none_or(|last: &&Token| adjacent(last, word)) {
            run.push(word);
            continue;
        }
        grouped(&run, crop, &mut boxes);
        run.clear();
        if numeric(&word.text) {
            run.push(word);
        } else if fragments(&word.text).any(sensitive) {
            boxes.push(word.bounds.region(crop, COVER_PADDING));
        }
    }
    grouped(&run, crop, &mut boxes);
    let area = |r: &Region| i64::from(r.width()) * i64::from(r.height());
    if boxes.len() > MAX_REGIONS || boxes.iter().map(area).sum::<i64>() > area(&crop) {
        boxes.into_iter().reduce(union).into_iter().collect()
    } else {
        boxes
    }
}

pub(super) fn scale(region: Region, crop: Region, numerator: i32, denominator: i32) -> Region {
    let region = region.within(crop);
    if region.width() == 0 || region.height() == 0 {
        return Region::new(Point::default(), Point::default());
    }
    let axis = |coord, origin, ceil: bool| {
        let value = i64::from(coord - origin) * i64::from(numerator);
        let denom = i64::from(denominator);
        ((value + if ceil { denom - 1 } else { 0 }) / denom) as i32
    };
    Region::new(
        Point {
            x: axis(region.low.x, crop.low.x, false),
            y: axis(region.low.y, crop.low.y, false),
        },
        Point {
            x: axis(region.high.x, crop.low.x, true),
            y: axis(region.high.y, crop.low.y, true),
        },
    )
}

fn adjacent(first: &Token, next: &Token) -> bool {
    let first = first.bounds;
    let next = next.bounds;
    let overlap = first.bottom.min(next.bottom) - first.top.max(next.top);
    (first.right..=first.right + 2.0 * (first.bottom - first.top)).contains(&next.left)
        && overlap > (first.bottom - first.top).min(next.bottom - next.top) / 2.0
}

fn grouped(run: &[&Token], crop: Region, boxes: &mut Vec<Region>) {
    for start in 0..run.len() {
        let mut joined = String::new();
        for (offset, token) in run[start..].iter().take(6).enumerate() {
            joined.push_str(&token.text);
            if joined.len() > 32 {
                break;
            }
            if sensitive(&joined) {
                boxes.push(cover(run[start].bounds, token.bounds, crop));
            }
            if offset > 0 && joined.bytes().filter(u8::is_ascii_digit).count() > 19 {
                break;
            }
        }
    }
}

fn cover(first: Bounds, last: Bounds, crop: Region) -> Region {
    union(
        first.region(crop, COVER_PADDING),
        last.region(crop, COVER_PADDING),
    )
}

pub(super) fn union(a: Region, b: Region) -> Region {
    Region::new(
        Point {
            x: a.low.x.min(b.low.x),
            y: a.low.y.min(b.low.y),
        },
        Point {
            x: a.high.x.max(b.high.x),
            y: a.high.y.max(b.high.y),
        },
    )
}

fn fragments(value: &str) -> impl Iterator<Item = &str> {
    value
        .split(|c: char| {
            !c.is_ascii_alphanumeric()
                && !matches!(c, '@' | '.' | '_' | '-' | '+' | '=' | '(' | ')')
        })
        .map(|token| token.trim_matches(['.', '(', ')', '=']))
        .filter(|token| !token.is_empty())
}

fn numeric(value: &str) -> bool {
    value.bytes().any(|c| c.is_ascii_digit())
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || b"()+- .".contains(&c))
}

fn sensitive(value: &str) -> bool {
    if let Some((local, domain)) = value.split_once('@') {
        return !local.is_empty()
            && domain.rsplit_once('.').is_some_and(|(host, tld)| {
                !host.is_empty()
                    && !host.contains('@')
                    && (2..=24).contains(&tld.len())
                    && tld.bytes().all(|c| c.is_ascii_alphabetic())
            });
    }
    let digits = value
        .bytes()
        .filter(u8::is_ascii_digit)
        .map(|c| c - b'0')
        .collect::<Vec<_>>();
    if numeric(value) {
        return is_card(&digits)
            || phone(value, &digits)
            || digits.len() == 18 && national_id(value);
    }
    national_id(value) || key(value)
}

fn phone(value: &str, all_digits: &[u8]) -> bool {
    let digits = if value.starts_with("+86") {
        &all_digits[2..]
    } else {
        all_digits
    };
    let mainland = digits.len() == 11 && digits[0] == 1 && digits[1] >= 3;
    let formatted = value.starts_with('+') || value.contains(['(', ')', '-']);
    let north_american = digits.len() == 10 || digits.len() == 11 && digits[0] == 1;
    mainland || north_american || formatted && (7..=15).contains(&digits.len())
}

fn is_card(digits: &[u8]) -> bool {
    (13..=19).contains(&digits.len())
        && digits.iter().any(|&d| d != digits[0])
        && digits
            .iter()
            .rev()
            .enumerate()
            .map(|(i, &digit)| {
                let doubled = digit * 2;
                if i % 2 == 0 {
                    digit
                } else {
                    doubled - 9 * u8::from(doubled > 9)
                }
            })
            .map(u16::from)
            .sum::<u16>()
            .is_multiple_of(10)
}

fn national_id(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 18 || !bytes[..17].iter().all(u8::is_ascii_digit) {
        return false;
    }
    let date = &bytes[6..14];
    (date.starts_with(b"19") || date.starts_with(b"20"))
        && (b"01"..=b"12").contains(&(&date[4..6]).try_into().expect("two bytes"))
        && (b"01"..=b"31").contains(&(&date[6..8]).try_into().expect("two bytes"))
        && (bytes[17].is_ascii_digit() || matches!(bytes[17], b'X' | b'x'))
}

fn key(value: &str) -> bool {
    if [
        ("sk-", 16),
        ("ghp_", 20),
        ("gho_", 20),
        ("github_pat_", 16),
        ("xoxb-", 10),
        ("xoxp-", 10),
        ("AKIA", 16),
        ("AIza", 35),
    ]
    .into_iter()
    .any(|(prefix, len)| {
        value
            .strip_prefix(prefix)
            .is_some_and(|rest| rest.len() >= len)
    }) {
        return true;
    }
    if value.starts_with("eyJ") {
        let parts: Vec<_> = value.split('.').collect();
        if parts.len() == 3 && parts.iter().all(|part| part.len() >= 8) {
            return true;
        }
    }
    value.len() >= 32
        && !value.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-')
        && value.bytes().filter(u8::is_ascii_digit).count() >= value.len().div_ceil(10)
        && value.bytes().any(|c| c.is_ascii_lowercase())
        && value.bytes().any(|c| c.is_ascii_uppercase())
        && value
            .as_bytes()
            .windows(2)
            .filter(|p| class(p[0]) != class(p[1]))
            .count()
            * 3
            >= value.len()
}

fn class(value: u8) -> u8 {
    match value {
        b'A'..=b'Z' => 0,
        b'a'..=b'z' => 1,
        b'0'..=b'9' => 2,
        _ => 3,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn token(text: &str, left: f32, top: f32) -> Token {
        Token {
            text: text.into(),
            bounds: Bounds {
                left,
                top,
                right: left + 20.0,
                bottom: top + 12.0,
            },
        }
    }

    #[test]
    fn downscaled_preview_covers_the_far_edge_without_changing_the_full_image_box() {
        let crop = Region::new(Point::default(), Point { x: 30, y: 30 });
        let cover = Region::new(Point { x: 1, y: 1 }, Point { x: 13, y: 15 });
        assert_eq!(scale(cover, crop, 30, 30), cover);
        let smallest = scale(cover, crop, 15, 30);
        assert_eq!(smallest.low, Point::default());
        assert_eq!(smallest.high, Point { x: 7, y: 8 });
    }

    #[test]
    fn detects_bilingual_email_phone_id_and_grouped_sample_card_from_ocr_geometry() {
        let crop = Region::new(Point::default(), Point { x: 200, y: 160 });
        let words = [
            token("Send", 0.0, 0.0),
            token("person@example.invalid", 30.0, 0.0),
            token("手机号：13800000000", 10.0, 30.0),
            token("证件示例11000019900101000X", 10.0, 50.0),
            token("4111", 10.0, 80.0),
            token("1111", 35.0, 80.0),
            token("1111", 60.0, 80.0),
            token("1111", 85.0, 80.0),
        ];
        let boxes = candidates(&words, crop);
        assert_eq!(boxes.len(), 4);
        assert_eq!(boxes[0].low.x, 27);
        assert_eq!(boxes[3].high.x, 108);
        assert!(!sensitive("OrdinaryProjectLabel"));
        assert!(!sensitive("person@example"));
        assert!(!is_card(&[4, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2]));
    }
}
