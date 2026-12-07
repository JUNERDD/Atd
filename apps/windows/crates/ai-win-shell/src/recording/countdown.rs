use std::time::{Duration, Instant};

const COUNT: u8 = 3;
const LENGTH: Duration = Duration::from_secs(COUNT as u64);

#[derive(Default)]
pub(super) struct Countdown(Option<Instant>);

impl Countdown {
    pub fn begin(&mut self, now: Instant) {
        self.0.get_or_insert(now + LENGTH);
    }

    pub fn remaining(&self, now: Instant) -> u8 {
        self.0.map_or(COUNT, |end| {
            end.saturating_duration_since(now)
                .as_nanos()
                .div_ceil(Duration::from_secs(1).as_nanos()) as u8
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waits_for_the_first_visible_turn_then_counts_full_seconds() {
        let mut count = Countdown::default();
        let armed = Instant::now() + Duration::from_secs(20);
        assert_eq!(count.remaining(armed), 3);
        count.begin(armed);
        count.begin(armed + Duration::from_secs(2));
        for (millis, seconds) in [
            (0, 3),
            (999, 3),
            (1_000, 2),
            (2_000, 1),
            (2_999, 1),
            (3_000, 0),
        ] {
            assert_eq!(
                count.remaining(armed + Duration::from_millis(millis)),
                seconds
            );
        }
    }
}
