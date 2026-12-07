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

pub(super) fn long_task_inhibits(current: bool, active_runs: Option<u64>) -> bool {
    active_runs.map_or(current, |count| count > 0)
}

#[cfg(test)]
#[test]
fn unknown_run_status_preserves_the_last_power_request_until_confirmed_completion() {
    let holding = [Some(1), None, Some(0)]
        .into_iter()
        .scan(false, |holding, count| {
            *holding = long_task_inhibits(*holding, count);
            Some(*holding)
        })
        .collect::<Vec<_>>();
    assert_eq!(holding, [true, true, false]);
    assert!(!long_task_inhibits(false, None));
}
