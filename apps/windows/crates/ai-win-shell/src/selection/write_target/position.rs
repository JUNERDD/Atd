const MAX_EDIT_UNITS: u32 = u16::MAX as u32 - 1;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Position {
    pub start: u32,
    pub end: u32,
    pub units: u32,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Observation {
    Waiting,
    Candidate,
    Changed,
}

impl Position {
    pub fn new(start: u32, end: u32, units: u32) -> Option<Self> {
        (start <= end && end <= units && units <= MAX_EDIT_UNITS).then_some(Self {
            start,
            end,
            units,
        })
    }

    pub fn collapsed_after(self) -> Self {
        Self {
            start: self.end,
            ..self
        }
    }

    pub fn insertion_capacity(self, limit: u32) -> u32 {
        limit
            .min(MAX_EDIT_UNITS)
            .saturating_sub(self.units - (self.end - self.start))
    }

    pub fn replaced(self, inserted: u32) -> Option<Self> {
        if inserted == 0 {
            return None;
        }
        let caret = self.start.checked_add(inserted)?;
        let total = self
            .units
            .checked_sub(self.end - self.start)?
            .checked_add(inserted)?;
        Self::new(caret, caret, total)
    }

    pub fn observe(self, expected: Self, actual: Self) -> Observation {
        if actual == expected {
            Observation::Candidate
        } else if actual == self {
            Observation::Waiting
        } else {
            Observation::Changed
        }
    }
}

pub(super) fn matches_inserted(expected: &str, actual: &[u16]) -> bool {
    actual.iter().copied().eq(expected.encode_utf16())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identical_cursor_motion_does_not_substitute_for_the_exact_inserted_text() {
        let expected = "中A";
        let actual: Vec<_> = expected.encode_utf16().collect();
        let unrelated: Vec<_> = "中B".encode_utf16().collect();
        assert!(matches_inserted(expected, &actual));
        assert!(!matches_inserted(expected, &unrelated));
        assert!(!matches_inserted(expected, &unrelated[..1]));
    }

    #[test]
    fn same_control_can_hold_old_positions_until_delivery_applies() {
        let before = Position::new(5, 8, 21).unwrap();
        let after = before.replaced(4).unwrap();
        assert_eq!(after, Position::new(9, 9, 22).unwrap());
        assert_eq!(before.observe(after, before), Observation::Waiting);
        assert_eq!(before.observe(after, after), Observation::Candidate);
    }

    #[test]
    fn a_background_selection_change_or_wrong_length_never_confirms_a_block() {
        let before = Position::new(5, 5, 21).unwrap();
        let expected = before.replaced(4).unwrap();
        for wrong in [
            Position::new(2, 2, 21),
            Position::new(9, 9, 21),
            Position::new(9, 10, 25),
            Position::new(10, 10, 25),
        ] {
            assert_eq!(
                before.observe(expected, wrong.unwrap()),
                Observation::Changed
            );
        }
        assert!(before.replaced(u32::MAX).is_none());
    }
}
