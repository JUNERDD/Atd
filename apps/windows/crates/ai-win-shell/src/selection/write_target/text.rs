use super::{Failure, position::Position};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct EditProfile {
    pub multiline: bool,
    pub limit: u32,
}

pub(in crate::capabilities::surfaces::selection) struct PreparedText {
    text: String,
    units: u32,
}

impl PreparedText {
    pub(super) fn new(
        source: &str,
        profile: EditProfile,
        position: Position,
    ) -> Result<Self, Failure> {
        let remaining = position.insertion_capacity(profile.limit);
        let mut text = String::with_capacity(source.len().min(remaining as usize * 3));
        let mut input = source.chars().peekable();
        let mut units = 0;
        while let Some(ch) = input.next() {
            match ch {
                '\r' | '\n' if profile.multiline => {
                    if ch == '\r' {
                        input.next_if_eq(&'\n');
                    }
                    text.push_str("\r\n");
                    units += 2;
                }
                '\t' if profile.multiline => {
                    text.push(ch);
                    units += 1;
                }
                ch if !ch.is_control() => {
                    text.push(ch);
                    units += ch.len_utf16() as u32;
                }
                _ => return Err(Failure::Unavailable),
            }
            if units > remaining {
                return Err(Failure::TooLong);
            }
        }
        if units == 0 {
            return Err(Failure::Unavailable);
        }
        Ok(Self { text, units })
    }

    pub(in crate::capabilities::surfaces::selection) fn chunks(&self, typing: bool) -> Vec<&str> {
        if !typing {
            return vec![&self.text];
        }
        let stride = self.units.div_ceil(8).max(32);
        let mut parts = Vec::new();
        let mut from = 0;
        let mut units = 0;
        for (index, ch) in self.text.char_indices() {
            let pending_lf =
                ch == '\n' && self.text.as_bytes().get(index.wrapping_sub(1)) == Some(&b'\r');
            if units >= stride && !pending_lf {
                parts.push(&self.text[from..index]);
                from = index;
                units = 0;
            }
            units += ch.len_utf16() as u32;
        }
        parts.push(&self.text[from..]);
        parts
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn prepare(text: &str, multiline: bool) -> Result<PreparedText, Failure> {
        PreparedText::new(
            text,
            EditProfile {
                multiline,
                limit: 65_534,
            },
            Position::new(0, 0, 0).unwrap(),
        )
    }

    #[test]
    fn a_single_line_refuses_a_newline_even_when_it_would_first_appear_in_the_second_chunk() {
        let input = format!("{}\n{}", "a".repeat(40), "b".repeat(120));
        let multiline = prepare(&input, true).unwrap();
        let chunks = multiline.chunks(true);
        assert_eq!(chunks[0], "a".repeat(32));
        assert!(chunks[1].contains("\r\n"));
        assert!(matches!(prepare(&input, false), Err(Failure::Unavailable)));
    }

    #[test]
    fn preflight_does_not_offer_a_prefix_for_unsupported_controls_or_empty_text() {
        for control in ['\0', '\u{1}', '\u{7f}', '\u{85}'] {
            let input = format!("{}{}", "x".repeat(40), control);
            assert!(matches!(prepare(&input, true), Err(Failure::Unavailable)));
        }
        assert!(matches!(prepare("A\tB", false), Err(Failure::Unavailable)));
        assert!(matches!(prepare("", true), Err(Failure::Unavailable)));
    }

    #[test]
    fn normalizes_line_endings_without_splitting_crlf_or_utf16_surrogate_pairs() {
        let prefix = "a".repeat(31);
        let before = format!("{prefix}\n{}😀\rfoo\r\n\tend", "b".repeat(31));
        let normalized = prepare(&before, true).unwrap();
        let chunks = normalized.chunks(true);
        assert_eq!(chunks[0], format!("{prefix}\r\n"));
        assert_eq!(chunks[1], format!("{}😀", "b".repeat(31)));
        assert_eq!(chunks[2], "\r\nfoo\r\n\tend");
        assert_eq!(normalized.chunks(false), vec![chunks.concat()]);
        assert_eq!(
            normalized.units as usize,
            chunks.concat().encode_utf16().count()
        );
    }

    #[test]
    fn preflight_counts_the_replaced_selection_and_every_normalized_utf16_unit() {
        let position = Position::new(3, 7, 10).unwrap();
        let profile = EditProfile {
            multiline: true,
            limit: 11,
        };
        let editing = PreparedText::new("A\n😀", profile, position).unwrap();
        assert_eq!(editing.units, 5);
        assert_eq!(position.replaced(editing.units).unwrap().units, 11);
        assert!(matches!(
            PreparedText::new("A\n😀", profile, position.collapsed_after()),
            Err(Failure::TooLong)
        ));
        assert!(matches!(
            PreparedText::new(
                "😀",
                EditProfile {
                    multiline: true,
                    limit: u32::MAX
                },
                Position::new(65_533, 65_533, 65_533).unwrap()
            ),
            Err(Failure::TooLong)
        ));
    }
    #[test]
    fn no_block_is_sent_when_full_preflight_rejects_a_late_control() {
        use super::super::{Check, Progress};
        use crate::capabilities::surfaces::selection::writeback::apply::apply;
        let invalid = format!("{}\n{}", "a".repeat(40), "b".repeat(120));
        let outcome = apply(invalid, true, |check, _| match check {
            Check::Preflight(text) => prepare(&text, false).map(Progress::Prepared),
            _ => panic!("a single-line rejection authorized a partial write"),
        });
        assert!(matches!(outcome, Err(Failure::Unavailable)));
    }

    #[test]
    fn a_lost_delivery_reply_never_retries_or_sends_the_rest() {
        use super::super::{Check, Progress};
        use crate::capabilities::surfaces::selection::writeback::apply::apply;
        let dispatched = std::cell::Cell::new(0);
        let outcome = apply("safe sample".repeat(20), true, |check, _| match check {
            Check::Preflight(text) => prepare(&text, false).map(Progress::Prepared),
            Check::Deliver(first) => {
                assert_eq!(first, "safe samplesafe samplesafe sampl");
                dispatched.set(dispatched.get() + 1);
                Err(Failure::Interrupted)
            }
            Check::After => panic!("a lost dispatch reply cannot advance the transaction"),
        });
        assert!(matches!(outcome, Err(Failure::Interrupted)));
        assert_eq!(dispatched.get(), 1);
    }

    #[test]
    fn each_subsequent_block_waits_for_exact_application() {
        use super::super::{Check, Progress};
        use crate::capabilities::surfaces::selection::writeback::apply::apply;
        let pending = std::cell::Cell::new(false);
        let sent = std::cell::Cell::new(0);
        let observed = std::cell::Cell::new(false);
        apply("safe sample".repeat(20), true, |check, _| match check {
            Check::Preflight(text) => prepare(&text, false).map(Progress::Prepared),
            Check::Deliver(_) => {
                assert!(!pending.replace(true));
                observed.set(false);
                sent.set(sent.get() + 1);
                Ok(Progress::Sent)
            }
            Check::After if !observed.replace(true) => Ok(Progress::Pending),
            Check::After => {
                assert!(pending.replace(false));
                Ok(Progress::Applied)
            }
        })
        .unwrap();
        assert!(sent.get() > 1);
        assert!(!pending.get());
    }
    #[test]
    fn preserves_first_refusal_and_marks_later_refusal_as_interrupted() {
        use super::super::{Check, Progress};
        use crate::capabilities::surfaces::selection::writeback::apply::apply;
        for (stop_at, expected) in [(1, Failure::Protected), (2, Failure::Interrupted)] {
            let sent = std::cell::Cell::new(0);
            let outcome = apply("safe sample".repeat(20), true, |check, _| match check {
                Check::Preflight(text) => prepare(&text, false).map(Progress::Prepared),
                Check::Deliver(_) => {
                    let index = sent.get() + 1;
                    sent.set(index);
                    if index == stop_at {
                        Ok(Progress::Refused(Failure::Protected))
                    } else {
                        Ok(Progress::Sent)
                    }
                }
                Check::After => Ok(Progress::Applied),
            });
            assert_eq!(outcome, Err(expected));
            assert_eq!(sent.get(), stop_at);
        }
    }
    #[test]
    fn failed_style_lookup_never_delivers_and_a_valid_zero_style_does() {
        use super::super::{Check, Progress};
        use crate::capabilities::surfaces::selection::{
            target::style_read::read_style, writeback::apply::apply,
        };
        use std::cell::Cell;

        for (preflight_error, delivery_error, sent, expected) in [
            (true, false, 0, Err(Failure::Protected)),
            (false, true, 0, Err(Failure::Protected)),
            (false, false, 1, Ok(())),
        ] {
            let deliveries = Cell::new(0);
            let query = |fails| {
                let error = Cell::new(1234);
                let phase = Cell::new(0);
                let style = read_style(
                    || {
                        assert_eq!(phase.replace(1), 0);
                        error.set(0);
                    },
                    || {
                        assert_eq!(phase.replace(2), 1);
                        assert_eq!(error.get(), 0);
                        if fails {
                            error.set(1400);
                        }
                        0
                    },
                    || {
                        assert_eq!(phase.replace(3), 2);
                        error.get() != 0
                    },
                );
                assert_eq!(phase.get(), 3);
                style
            };
            let outcome = apply("authorized text".into(), false, |check, _| match check {
                Check::Preflight(text) => {
                    assert_eq!(query(preflight_error)?, 0);
                    prepare(&text, false).map(Progress::Prepared)
                }
                Check::Deliver(text) => {
                    match query(delivery_error) {
                        Err(failure) => return Ok(Progress::Refused(failure)),
                        Ok(style) => assert_eq!(style, 0),
                    }
                    assert_eq!(text, "authorized text");
                    deliveries.set(deliveries.get() + 1);
                    Ok(Progress::Sent)
                }
                Check::After => Ok(Progress::Applied),
            });
            assert_eq!(outcome, expected);
            assert_eq!(deliveries.get(), sent);
        }
    }
}
