pub fn idle_seconds(now: u64, last_input: u32) -> f64 {
    f64::from((now as u32).wrapping_sub(last_input)) / 1000.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn elapsed_time_handles_the_win32_input_clock_rollover() {
        assert_eq!(idle_seconds(995, 0), 0.995);
        assert_eq!(
            idle_seconds(u64::from(u32::MAX) + 1001, u32::MAX - 499),
            1.5
        );
    }
}
