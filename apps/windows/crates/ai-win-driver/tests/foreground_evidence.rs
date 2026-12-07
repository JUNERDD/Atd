#[path = "../src/input/evidence.rs"]
mod evidence;

use evidence::{Evidence, may_have_dispatched};
use std::time::{Duration, Instant};

#[test]
fn only_the_same_fresh_observation_can_authorize_the_final_input_edge() {
    let now = Instant::now();
    let verified = Evidence::new(8, now);
    assert!(verified.current(8, now + Duration::from_millis(399)));
    assert!(!verified.current(9, now));
    assert!(!verified.current(8, now + Duration::from_millis(400)));
}

#[test]
fn a_previous_button_or_partial_packet_counts_as_dispatch() {
    assert!(!may_have_dispatched(false, 0));
    assert!(may_have_dispatched(true, 0));
    assert!(may_have_dispatched(false, 1));
}
