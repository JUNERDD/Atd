use super::{MOD_ALT, MOD_CONTROL, MOD_SHIFT, MOD_WIN};

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum Modifier {
    Alt,
    Control,
    Shift,
    Win,
}

impl Modifier {
    pub const SIDES: [(Self, [u8; 2]); 4] = [
        (Self::Alt, [0xa4, 0xa5]),
        (Self::Control, [0xa2, 0xa3]),
        (Self::Shift, [0xa0, 0xa1]),
        (Self::Win, [0x5b, 0x5c]),
    ];

    fn family(self) -> u8 {
        match self {
            Self::Alt => MOD_ALT,
            Self::Control => MOD_CONTROL,
            Self::Shift => MOD_SHIFT,
            Self::Win => MOD_WIN,
        }
    }
}

/// Eight known left/right modifier keys; ordinary input never enters this bitset.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Sides(u8);

impl Sides {
    /// Returns the changed modifier and whether this side actually changed.
    pub fn key(&mut self, vk: u8, down: bool) -> Option<(Modifier, bool)> {
        for (offset, (modifier, keys)) in Modifier::SIDES.iter().enumerate() {
            if let Some(side) = keys.iter().position(|&key| key == vk) {
                let bit = 1 << (offset * 2 + side);
                let previous = self.0;
                self.0 = (self.0 & !bit) | if down { bit } else { 0 };
                return Some((*modifier, previous != self.0));
            }
        }
        None
    }

    pub fn families(self) -> u8 {
        let mut modifiers = 0;
        for (offset, (modifier, _)) in Modifier::SIDES.iter().enumerate() {
            if self.0 & (3 << (offset * 2)) != 0 {
                modifiers |= modifier.family();
            }
        }
        modifiers
    }
}

const INTERVAL_MS: u32 = 400;
const SECOND_LIMIT_MS: u32 = 350;

#[derive(Clone, Copy, Debug, Default)]
enum Phase {
    #[default]
    Idle,
    Down(Modifier, u32),
    Tapped(Modifier, u32),
    Second(Modifier, u32),
}

#[derive(Debug, Default)]
pub struct DoubleTap(Phase);

impl DoubleTap {
    pub fn cancel(&mut self) {
        self.0 = Phase::Idle;
    }

    /// Updates on a real side change only. The caller supplies the watched modifier, or None
    /// for a different modifier. Capturing two sides at once does not count as tapping one key.
    pub fn change(
        &mut self,
        watch: Option<Modifier>,
        sides: Sides,
        down: bool,
        now: u32,
    ) -> Option<Modifier> {
        let Some(modifier) = watch.filter(|&modifier| modifier != Modifier::Win) else {
            self.cancel();
            return None;
        };
        if down && sides.0.count_ones() == 1 {
            self.0 = match self.0 {
                Phase::Tapped(previous, at)
                    if previous == modifier && now.wrapping_sub(at) <= INTERVAL_MS =>
                {
                    Phase::Second(modifier, now)
                }
                _ => Phase::Down(modifier, now),
            };
            return None;
        }
        let phase = std::mem::take(&mut self.0);
        if down || sides.0 != 0 {
            return None;
        }
        match phase {
            Phase::Down(previous, at)
                if previous == modifier && now.wrapping_sub(at) <= INTERVAL_MS =>
            {
                self.0 = Phase::Tapped(previous, at);
                None
            }
            Phase::Second(previous, at)
                if previous == modifier && now.wrapping_sub(at) <= SECOND_LIMIT_MS =>
            {
                Some(modifier)
            }
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(
        model: &mut DoubleTap,
        sides: &mut Sides,
        key: u8,
        down: bool,
        at: u32,
    ) -> Option<Modifier> {
        let (modifier, changed) = sides.key(key, down).unwrap();
        changed
            .then(|| model.change(Some(modifier), *sides, down, at))
            .flatten()
    }

    #[test]
    fn accepts_a_lone_modifier_across_sides_and_clock_wrap() {
        let mut model = DoubleTap::default();
        let mut sides = Sides::default();
        for (key, down, at) in [
            (0xa2, true, u32::MAX - 100),
            (0xa2, false, u32::MAX - 70),
            (0xa3, true, 35),
        ] {
            assert_eq!(event(&mut model, &mut sides, key, down, at), None);
        }
        assert_eq!(
            event(&mut model, &mut sides, 0xa3, false, 100),
            Some(Modifier::Control)
        );
    }

    #[test]
    fn both_sides_must_release_and_other_input_cancels_a_tap() {
        let mut model = DoubleTap::default();
        let mut sides = Sides::default();
        for (key, down, at) in [
            (0xa4, true, 10),
            (0xa4, false, 20),
            (0xa5, true, 40),
            (0xa4, true, 50),
            (0xa5, false, 60),
        ] {
            assert_eq!(event(&mut model, &mut sides, key, down, at), None);
        }
        assert_eq!(sides.families(), MOD_ALT);
        assert_eq!(event(&mut model, &mut sides, 0xa4, false, 80), None);
        assert_eq!(sides.families(), 0);
        assert_eq!(event(&mut model, &mut sides, 0xa4, true, 100), None);
        assert_eq!(event(&mut model, &mut sides, 0xa4, false, 120), None);
        assert_eq!(event(&mut model, &mut sides, 0xa5, true, 130), None);
        model.cancel();
        assert_eq!(event(&mut model, &mut sides, 0xa5, false, 140), None);
    }

    #[test]
    fn holding_the_second_press_or_tapping_the_windows_key_never_fires() {
        let mut model = DoubleTap::default();
        let mut sides = Sides::default();
        for (key, down, at) in [
            (0x5b, true, 0),
            (0x5b, false, 10),
            (0x5c, true, 20),
            (0x5c, false, 30),
            (0xa0, true, 40),
            (0xa0, false, 50),
            (0xa1, true, 70),
            (0xa1, false, 421),
        ] {
            assert_eq!(event(&mut model, &mut sides, key, down, at), None);
        }
    }
}
